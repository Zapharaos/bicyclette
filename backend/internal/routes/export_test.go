package routes

import (
	"context"
	"encoding/xml"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/spf13/viper"
)

// two parts: km 0-0.02 today, then km 0.02-0.03 a day later.
var twoParts = Samples{
	{1000, 45.1, 5.7, 200, 0, 150, 80, 120, 1},
	{1001, 45.1001, 5.7, 201, 10, 160, 82, 0, 1},
	{1002, 45.1002, 5.7, 202, 20, 170, 84, 125, 1},
	{87400, 45.1003, 5.7, 203, 25, 180, 86, 130, 2},
	{87401, 45.1004, 5.7, 204, 30, 190, 88, 131, 2},
}

func TestTCX(t *testing.T) {
	var doc tcxDoc
	if err := xml.Unmarshal(TCX("Col", twoParts, true), &doc); err != nil {
		t.Fatal(err)
	}
	laps := doc.Activities.Activity.Laps
	if len(laps) != 2 || len(laps[0].Trackpoint) != 3 || len(laps[1].Trackpoint) != 2 {
		t.Fatalf("laps = %+v", laps)
	}
	if laps[0].TotalTime != 2 || laps[0].Distance != 20 || laps[1].TotalTime != 1 || laps[1].Distance != 5 {
		t.Errorf("lap totals = %v/%v, %v/%v", laps[0].TotalTime, laps[0].Distance, laps[1].TotalTime, laps[1].Distance)
	}
	if laps[0].Trackpoint[1].HR != nil || laps[0].Trackpoint[2].HR.Value != 125 {
		t.Error("heart rate: missing reading must be left out")
	}
	out := string(TCX("Col", twoParts.only(2), true))
	if !strings.Contains(out, "<DistanceMeters>0</DistanceMeters>") || !strings.Contains(out, "<ns3:Watts>180</ns3:Watts>") {
		t.Errorf("part 2 should start at 0 m and carry watts:\n%s", out)
	}
	if noGPS := string(TCX("Col", twoParts, false)); strings.Contains(noGPS, "Position") || !strings.Contains(noGPS, "<ns3:Watts>") {
		t.Error("without gps: positions must be left out, the rest kept")
	}
	if twoParts.parts() != 2 || len(twoParts.only(1)) != 3 || len(twoParts.only(0)) != 5 {
		t.Error("parts / only")
	}
}

func TestRideInputSamples(t *testing.T) {
	base := RideInput{StartedAt: time.Now(), DurationS: 10}
	for name, s := range map[string]Samples{
		"short sample":   {{1, 2, 3}},
		"part 0":         {{1, 0, 0, 0, 0, 0, 0, 0, 0}},
		"time goes back": {{2, 0, 0, 0, 0, 0, 0, 0, 1}, {1, 0, 0, 0, 0, 0, 0, 0, 1}},
		"part goes back": {{1, 0, 0, 0, 0, 0, 0, 0, 2}, {2, 0, 0, 0, 0, 0, 0, 0, 1}},
	} {
		in := base
		in.Samples = s
		if in.valid() {
			t.Errorf("%s: accepted", name)
		}
	}
	base.Samples = twoParts
	if !base.valid() {
		t.Error("two parts refused")
	}
}

func TestStravaUpload(t *testing.T) {
	polls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer tok" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/uploads":
			if r.FormValue("data_type") != "tcx" || r.FormValue("external_id") != "ext" {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"id":7,"status":"Your activity is still being processed."}`))
		case r.URL.Path == "/uploads/7":
			polls++
			_, _ = w.Write([]byte(`{"id":7,"activity_id":99}`))
		}
	}))
	defer srv.Close()
	viper.Set("auth.strava.api_url", srv.URL)
	up, err := stravaUpload(context.Background(), "tok", "Col", "ext", TCX("Col", twoParts, true))
	if err != nil || up.ActivityID != 99 || polls != 1 {
		t.Fatalf("up = %+v, err = %v, polls = %d", up, err, polls)
	}

	dup := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(`{"id":8,"error":"ride.tcx duplicate of activity 99"}`))
	}))
	defer dup.Close()
	viper.Set("auth.strava.api_url", dup.URL)
	if _, err := stravaUpload(context.Background(), "tok", "Col", "ext", nil); !errors.Is(err, errStravaDuplicate) {
		t.Errorf("duplicate: err = %v", err)
	}
}

func TestExportStep(t *testing.T) {
	for body, want := range map[string]int{
		`{"name":"Col","samples":[[1,45,5,200,0,150,80,120,1]]}`: http.StatusOK,
		`{"name":"","samples":[[1,45,5,200,0,150,80,120,1]]}`:    http.StatusBadRequest,
		`{"name":"Col","samples":[]}`:                            http.StatusBadRequest,
		`{"name":"Col","samples":[[1,2,3]]}`:                     http.StatusBadRequest,
	} {
		rec := httptest.NewRecorder()
		ExportStep(rec, httptest.NewRequest(http.MethodPost, "/?gps=false", strings.NewReader(body)))
		if rec.Code != want {
			t.Errorf("%s: %d, want %d", body, rec.Code, want)
		}
		if want == http.StatusOK && (strings.Contains(rec.Body.String(), "Position") || !strings.Contains(rec.Body.String(), "<Notes>Col</Notes>")) {
			t.Errorf("tcx without gps:\n%s", rec.Body.String())
		}
	}
}
