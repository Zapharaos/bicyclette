package routes

import (
	"bytes"
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"math"
	"mime/multipart"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/Zapharaos/bicyclette/backend/internal/auth"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/spf13/viper"
	"go.uber.org/zap"
)

// sampleWidth is the length of one sample: t, lat, lon, ele, distance, power, cadence, hr, part.
const sampleWidth = 9

// Samples is a ride second by second, stored as JSON.
type Samples [][]float64

func (s *Samples) Scan(src any) error {
	b, ok := src.([]byte)
	if !ok {
		return fmt.Errorf("samples: unexpected %T", src)
	}
	return json.Unmarshal(b, s)
}

func (s Samples) Value() (driver.Value, error) {
	if s == nil {
		return []byte("[]"), nil
	}
	return json.Marshal(s)
}

// valid: full samples, in time order, steps numbered from 1 and never going back.
func (s Samples) valid() bool {
	for i, smp := range s {
		if len(smp) != sampleWidth || smp[8] < 1 || (i > 0 && (smp[0] < s[i-1][0] || smp[8] < s[i-1][8])) {
			return false
		}
		for _, v := range smp {
			if math.IsNaN(v) || math.IsInf(v, 0) || math.Abs(v) > 1e10 {
				return false
			}
		}
	}
	return true
}

// parts is the number of the last part, 0 without samples.
func (s Samples) parts() int {
	if len(s) == 0 {
		return 0
	}
	return int(s[len(s)-1][8])
}

// only keeps one part (part > 0) or the whole ride (part 0).
func (s Samples) only(part int) Samples {
	if part == 0 {
		return s
	}
	var out Samples
	for _, smp := range s {
		if int(smp[8]) == part {
			out = append(out, smp)
		}
	}
	return out
}

type tcxDoc struct {
	XMLName    xml.Name `xml:"TrainingCenterDatabase"`
	Xmlns      string   `xml:"xmlns,attr"`
	XmlnsTPX   string   `xml:"xmlns:ns3,attr"`
	Activities struct {
		Activity struct {
			Sport string   `xml:"Sport,attr"`
			ID    string   `xml:"Id"`
			Laps  []tcxLap `xml:"Lap"`
			Notes string   `xml:"Notes,omitempty"`
		} `xml:"Activity"`
	} `xml:"Activities"`
}

type tcxLap struct {
	StartTime  string     `xml:"StartTime,attr"`
	TotalTime  float64    `xml:"TotalTimeSeconds"`
	Distance   float64    `xml:"DistanceMeters"`
	Calories   int        `xml:"Calories"` // required by the schema; Strava and Garmin work it out themselves
	Intensity  string     `xml:"Intensity"`
	Trigger    string     `xml:"TriggerMethod"`
	Trackpoint []tcxPoint `xml:"Track>Trackpoint"`
}

type tcxPoint struct {
	Time     string `xml:"Time"`
	Position *struct {
		Lat float64 `xml:"LatitudeDegrees"`
		Lon float64 `xml:"LongitudeDegrees"`
	} `xml:"Position,omitempty"`
	Ele      float64 `xml:"AltitudeMeters"`
	Distance float64 `xml:"DistanceMeters"`
	HR       *struct {
		Value int `xml:"Value"`
	} `xml:"HeartRateBpm,omitempty"`
	Cadence int `xml:"Cadence"`
	Watts   int `xml:"Extensions>ns3:TPX>ns3:Watts"`
}

// TCX writes samples as a Garmin TCX activity, one lap per part. Distances start at 0,
// so a part ridden from km 40 reads as a ride of its own. Without gps the file has no
// positions: Strava shows no map and matches no real-world segments.
func TCX(name string, s Samples, gps bool) []byte {
	var doc tcxDoc
	doc.Xmlns = "http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"
	doc.XmlnsTPX = "http://www.garmin.com/xmlschemas/ActivityExtension/v2"
	act := &doc.Activities.Activity
	act.Sport, act.Notes = "Biking", name
	if len(s) == 0 {
		return nil
	}
	at := func(t float64) string { return time.Unix(int64(t), 0).UTC().Format(time.RFC3339) }
	act.ID = at(s[0][0])
	start := s[0][4]
	for i, smp := range s {
		if i == 0 || smp[8] != s[i-1][8] {
			act.Laps = append(act.Laps, tcxLap{StartTime: at(smp[0]), Intensity: "Active", Trigger: "Manual"})
		}
		lap := &act.Laps[len(act.Laps)-1]
		p := tcxPoint{Time: at(smp[0]), Ele: smp[3], Distance: smp[4] - start, Watts: int(smp[5]), Cadence: int(smp[6])}
		if gps {
			p.Position = &struct {
				Lat float64 `xml:"LatitudeDegrees"`
				Lon float64 `xml:"LongitudeDegrees"`
			}{smp[1], smp[2]}
		}
		if smp[7] > 0 {
			p.HR = &struct {
				Value int `xml:"Value"`
			}{int(smp[7])}
		}
		if len(lap.Trackpoint) > 0 {
			lap.TotalTime += smp[0] - s[i-1][0]
			lap.Distance += smp[4] - s[i-1][4]
		}
		lap.Trackpoint = append(lap.Trackpoint, p)
	}
	out, _ := xml.Marshal(doc)
	return append([]byte(xml.Header), out...)
}

// rideSamples loads one of the rider's rides for export, keeping the part asked for (?part=, 0 = all).
func (s *Store) rideSamples(r *http.Request) (name string, part int, samples Samples, err error) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		return "", 0, nil, sql.ErrNoRows
	}
	if q := r.URL.Query().Get("part"); q != "" {
		if part, err = strconv.Atoi(q); err != nil || part < 0 {
			return "", 0, nil, sql.ErrNoRows
		}
	}
	userID, _ := auth.UserID(r.Context())
	var row struct {
		Name    string  `db:"route_name"`
		Samples Samples `db:"samples"`
	}
	if err = s.db.GetContext(r.Context(), &row, `SELECT route_name, samples FROM rides WHERE id = $1 AND user_id = $2`, id, userID); err != nil {
		return "", 0, nil, err
	}
	samples = row.Samples.only(part)
	if len(samples) == 0 {
		return "", 0, nil, sql.ErrNoRows
	}
	if part > 0 && row.Samples.parts() > 1 {
		row.Name += fmt.Sprintf(" (step %d)", part)
	}
	return row.Name, part, samples, nil
}

// ExportRide answers a ride, or one of its parts, as a TCX file any training app can import.
//
//	@Id			ExportRide
//	@Summary	Download a ride as TCX
//	@Tags		Rides
//	@Security	Session
//	@Produce	application/vnd.garmin.tcx+xml
//	@Param		id		path	string	true	"Ride id"
//	@Param		part	query	int		false	"Only this part (1, 2…); the whole ride when left out"
//	@Param		gps		query	bool	false	"false leaves the GPS positions out (default true)"
//	@Success	200		{file}	file
//	@Failure	404		"No such ride, part, or no recording"
//	@Router		/api/v1/rides/{id}/tcx [get]
func (s *Store) ExportRide(w http.ResponseWriter, r *http.Request) {
	name, _, samples, err := s.rideSamples(r)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		w.WriteHeader(http.StatusNotFound)
		return
	case err != nil:
		zap.L().Error("routes.ExportRide", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/vnd.garmin.tcx+xml")
	w.Header().Set("Content-Disposition", `attachment; filename="ride.tcx"`)
	_, _ = w.Write(TCX(name, samples, withGPS(r)))
}

// StravaUpload is where an upload to Strava ended.
type StravaUpload struct {
	// ActivityID is set once Strava has processed the file; empty while it still works on it.
	ActivityID int64 `json:"activityId,omitempty"`
}

// UploadToStrava sends a ride, or one of its parts, to the rider's linked Strava account.
//
//	@Id			UploadRideToStrava
//	@Summary	Send a ride to Strava
//	@Tags		Rides
//	@Security	Session
//	@Produce	json
//	@Param		id		path		string	true	"Ride id"
//	@Param		part	query		int		false	"Only this part (1, 2…); the whole ride when left out"
//	@Param		gps		query		bool	false	"false leaves the GPS positions out: no map, no real-world segments (default true)"
//	@Success	200		{object}	StravaUpload
//	@Failure	404		"No such ride, part, or no recording"
//	@Failure	409		{string}	string	"strava-not-linked or strava-duplicate"
//	@Failure	502		{string}	string	"strava-failed"
//	@Router		/api/v1/rides/{id}/strava [post]
func (s *Store) UploadToStrava(a *auth.Auth) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		name, part, samples, err := s.rideSamples(r)
		switch {
		case errors.Is(err, sql.ErrNoRows):
			w.WriteHeader(http.StatusNotFound)
			return
		case err != nil:
			zap.L().Error("routes.UploadToStrava", zap.Error(err))
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		sendToStrava(w, r, a, name, fmt.Sprintf("bicyclette-%s-%d", chi.URLParam(r, "id"), part), samples)
	}
}

// sendToStrava uploads samples to the rider's Strava account and answers how it went.
func sendToStrava(w http.ResponseWriter, r *http.Request, a *auth.Auth, name, externalID string, samples Samples) {
	userID, _ := auth.UserID(r.Context())
	token, err := a.StravaToken(r.Context(), userID)
	if errors.Is(err, auth.ErrStravaNotLinked) {
		http.Error(w, "strava-not-linked", http.StatusConflict)
		return
	} else if err != nil {
		zap.L().Warn("routes.UploadToStrava: token", zap.Error(err))
		http.Error(w, "strava-not-linked", http.StatusConflict) // a refused refresh means the rider must link again
		return
	}
	up, err := stravaUpload(r.Context(), token, name, externalID, TCX(name, samples, withGPS(r)))
	switch {
	case errors.Is(err, errStravaDuplicate):
		http.Error(w, "strava-duplicate", http.StatusConflict)
	case err != nil:
		zap.L().Warn("routes.UploadToStrava", zap.Error(err))
		http.Error(w, "strava-failed", http.StatusBadGateway)
	default:
		writeJSON(w, up)
	}
}

// StepInput is a step of a ride still being ridden, sent to be exported before the ride is saved.
type StepInput struct {
	Name    string  `json:"name" validate:"required"`
	Samples Samples `json:"samples" validate:"required"`
}

func readStep(w http.ResponseWriter, r *http.Request) (StepInput, bool) {
	var in StepInput
	err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxRideBody)).Decode(&in)
	in.Name = strings.TrimSpace(in.Name)
	if err != nil || len(in.Samples) == 0 || !in.Samples.valid() || in.Name == "" || len(in.Name) > 300 {
		w.WriteHeader(http.StatusBadRequest)
		return in, false
	}
	return in, true
}

// ExportStep answers a step of a ride in progress as a TCX file.
//
//	@Id			ExportStep
//	@Summary	Download a step of a ride in progress as TCX
//	@Tags		Rides
//	@Security	Session
//	@Accept		json
//	@Produce	application/vnd.garmin.tcx+xml
//	@Param		step	body	StepInput	true	"The step"
//	@Param		gps		query	bool		false	"false leaves the GPS positions out (default true)"
//	@Success	200		{file}	file
//	@Failure	400		"Invalid step"
//	@Router		/api/v1/rides/steps/tcx [post]
func ExportStep(w http.ResponseWriter, r *http.Request) {
	in, ok := readStep(w, r)
	if !ok {
		return
	}
	w.Header().Set("Content-Type", "application/vnd.garmin.tcx+xml")
	w.Header().Set("Content-Disposition", `attachment; filename="ride.tcx"`)
	_, _ = w.Write(TCX(in.Name, in.Samples, withGPS(r)))
}

// UploadStepToStrava sends a step of a ride in progress to the rider's Strava account.
//
//	@Id			UploadStepToStrava
//	@Summary	Send a step of a ride in progress to Strava
//	@Tags		Rides
//	@Security	Session
//	@Accept		json
//	@Produce	json
//	@Param		step	body		StepInput	true	"The step"
//	@Param		gps		query		bool		false	"false leaves the GPS positions out (default true)"
//	@Success	200		{object}	StravaUpload
//	@Failure	400		"Invalid step"
//	@Failure	409		{string}	string	"strava-not-linked or strava-duplicate"
//	@Failure	502		{string}	string	"strava-failed"
//	@Router		/api/v1/rides/steps/strava [post]
func UploadStepToStrava(a *auth.Auth) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		in, ok := readStep(w, r)
		if !ok {
			return
		}
		sendToStrava(w, r, a, in.Name, fmt.Sprintf("bicyclette-step-%d", int64(in.Samples[0][0])), in.Samples)
	}
}

func withGPS(r *http.Request) bool { return r.URL.Query().Get("gps") != "false" }

var errStravaDuplicate = errors.New("strava: duplicate")

type stravaUploadStatus struct {
	ID         int64  `json:"id"`
	Error      string `json:"error"`
	ActivityID int64  `json:"activity_id"`
}

// stravaUpload posts the TCX and waits a few seconds for Strava to turn it into an activity.
func stravaUpload(ctx context.Context, token, name, externalID string, file []byte) (StravaUpload, error) {
	api := strings.TrimRight(viper.GetString("auth.strava.api_url"), "/")
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	for k, v := range map[string]string{"data_type": "tcx", "name": name, "external_id": externalID, "trainer": "1", "sport_type": "VirtualRide"} {
		_ = mw.WriteField(k, v)
	}
	fw, _ := mw.CreateFormFile("file", "ride.tcx")
	_, _ = fw.Write(file)
	_ = mw.Close()

	st, err := stravaCall(ctx, token, http.MethodPost, api+"/uploads", &body, mw.FormDataContentType())
	for try := 0; err == nil && st.Error == "" && st.ActivityID == 0 && try < 8; try++ {
		select {
		case <-ctx.Done():
			return StravaUpload{}, ctx.Err()
		case <-time.After(1500 * time.Millisecond):
		}
		st, err = stravaCall(ctx, token, http.MethodGet, fmt.Sprintf("%s/uploads/%d", api, st.ID), nil, "")
	}
	switch {
	case err != nil:
		return StravaUpload{}, err
	case strings.Contains(st.Error, "duplicate"):
		return StravaUpload{}, errStravaDuplicate
	case st.Error != "":
		return StravaUpload{}, errors.New(st.Error)
	}
	return StravaUpload{ActivityID: st.ActivityID}, nil
}

func stravaCall(ctx context.Context, token, method, url string, body io.Reader, contentType string) (stravaUploadStatus, error) {
	req, err := http.NewRequestWithContext(ctx, method, url, body)
	if err != nil {
		return stravaUploadStatus{}, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return stravaUploadStatus{}, err
	}
	defer res.Body.Close()
	var st stravaUploadStatus
	err = json.NewDecoder(io.LimitReader(res.Body, 1<<16)).Decode(&st)
	if st.Error != "" {
		return st, nil // Strava refused the file (duplicate, malformed): the caller explains it
	}
	if err != nil || res.StatusCode >= 300 {
		return st, fmt.Errorf("strava %s: %d", method, res.StatusCode)
	}
	return st, nil
}
