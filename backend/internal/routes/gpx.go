// Package routes keeps the routes a rider imports from GPX: the track, its stats and its elevation profile.
package routes

import (
	"encoding/xml"
	"errors"
	"io"
	"math"
	"strings"
	"time"
)

// Point is one track point. Dist is metres from the start of the route.
type Point struct {
	Lat  float64 `json:"lat" validate:"required"`
	Lon  float64 `json:"lon" validate:"required"`
	Ele  float64 `json:"ele" validate:"required"`
	Dist float64 `json:"dist" validate:"required"`
}

// Stats sums up a route.
type Stats struct {
	DistanceM      float64 `db:"distance_m" json:"distanceM" validate:"required"`
	ElevationGainM float64 `db:"elevation_gain_m" json:"elevationGainM" validate:"required"`
	ElevationLossM float64 `db:"elevation_loss_m" json:"elevationLossM" validate:"required"`
	MinElevationM  float64 `db:"min_elevation_m" json:"minElevationM" validate:"required"`
	MaxElevationM  float64 `db:"max_elevation_m" json:"maxElevationM" validate:"required"`
	// MaxGrade is the steepest percent grade over any 100 m stretch.
	MaxGrade float64 `db:"max_grade" json:"maxGrade" validate:"required"`
	// DurationS is the time the file plans (Komoot writes one per point), else an estimate.
	DurationS float64 `db:"duration_s" json:"durationS" validate:"required"`
	// DurationEstimated is true when the file had no times and DurationS is our estimate.
	DurationEstimated bool `db:"duration_estimated" json:"durationEstimated" validate:"required"`
}

// ErrNoTrack means the file held fewer than two points with an elevation.
var ErrNoTrack = errors.New("no track in the GPX file")

// maxPoints is over 24 hours at one point a second.
const maxPoints = 100_000

// ErrTooLong means the file held more than maxPoints points.
// maxDepth is far more than any GPX extension nests; without it, a small file of nested elements would take hours.
const maxDepth = 64

var ErrTooLong = errors.New("too many points in the GPX file")

type gpxPoint struct {
	Lat  float64    `xml:"lat,attr"`
	Lon  float64    `xml:"lon,attr"`
	Ele  *float64   `xml:"ele"`
	Time *time.Time `xml:"time"`
}

// readGPX walks the file and keeps its points as they come, so a huge file is refused before it fills the memory.
func readGPX(r io.Reader) (name string, track, route []gpxPoint, err error) {
	var trackName, routeName string
	names := map[string]*string{"metadata/name": &name, "trk/name": &trackName, "rte/name": &routeName}
	lines := map[string]*[]gpxPoint{"trk/trkseg/trkpt": &track, "rte/rtept": &route}
	dec := xml.NewDecoder(r)
	var path []string // the open elements, the root first
	for {
		tok, err := dec.Token()
		if err != nil {
			return "", nil, nil, err // io.EOF too: the root element was not closed, or is missing
		}
		switch t := tok.(type) {
		case xml.StartElement:
			if path = append(path, t.Name.Local); len(path) > maxDepth {
				return "", nil, nil, errors.New("elements nested too deep in the GPX file")
			}
			at := strings.Join(path[1:], "/")
			if line := lines[at]; line != nil {
				var p gpxPoint
				if err := dec.DecodeElement(&p, &t); err != nil {
					return "", nil, nil, err
				}
				if *line = append(*line, p); len(*line) > maxPoints {
					return "", nil, nil, ErrTooLong
				}
			} else if n := names[at]; n != nil && *n == "" {
				if err := dec.DecodeElement(n, &t); err != nil {
					return "", nil, nil, err
				}
			} else {
				continue
			}
			path = path[:len(path)-1] // DecodeElement read its end too
		case xml.EndElement:
			if path = path[:len(path)-1]; len(path) > 0 {
				continue
			}
			if name == "" {
				name = trackName
			}
			if name == "" && len(track) == 0 {
				name = routeName
			}
			return name, track, route, nil
		}
	}
}

// ParseGPX reads the tracks (or, failing that, the planned routes) of a GPX file as one line.
// Points without a believable elevation are skipped: the trainer needs the slope.
func ParseGPX(r io.Reader) (name string, points []Point, duration time.Duration, err error) {
	name, raw, route, err := readGPX(r)
	if err != nil {
		return "", nil, 0, err
	}
	if len(raw) == 0 {
		raw = route
	}
	var first, last *time.Time
	for _, p := range raw {
		if p.Time != nil {
			if first == nil {
				first = p.Time
			}
			last = p.Time
		}
		// Written so that NaN fails too. No road is 10 km high or deep, and a huge value would make the
		// climbing infinite, which JSON cannot carry.
		if p.Ele == nil || !(math.Abs(*p.Ele) <= 10000 && math.Abs(p.Lat) <= 90 && math.Abs(p.Lon) <= 180) {
			continue
		}
		pt := Point{Lat: p.Lat, Lon: p.Lon, Ele: *p.Ele}
		if n := len(points); n > 0 {
			pt.Dist = points[n-1].Dist + haversine(points[n-1], pt)
		}
		points = append(points, pt)
	}
	if len(points) < 2 {
		return "", nil, 0, ErrNoTrack
	}
	if first != nil {
		duration = last.Sub(*first)
	}
	return strings.TrimSpace(name), points, max(duration, 0), nil
}

// ComputeStats sums up points (at least one). duration is the file's own, 0 when it had none.
func ComputeStats(points []Point, duration time.Duration) Stats {
	s := Stats{DistanceM: points[len(points)-1].Dist, MinElevationM: points[0].Ele, MaxElevationM: points[0].Ele}
	// Elevation jitters: count a climb or descent only once it passes 1 m. Planner files (Komoot) are already
	// smooth, and more than 1 m drops real climbing there (their 620 m route reads 475 m at 3 m, 527 m at 1 m).
	const hysteresis = 1.0
	ref := points[0].Ele
	start := 0
	for i, p := range points {
		s.MinElevationM = math.Min(s.MinElevationM, p.Ele)
		s.MaxElevationM = math.Max(s.MaxElevationM, p.Ele)
		if d := p.Ele - ref; d >= hysteresis {
			s.ElevationGainM += d
			ref = p.Ele
		} else if d <= -hysteresis {
			s.ElevationLossM -= d
			ref = p.Ele
		}
		// Grade over the shortest stretch ending here that is at least 100 m long.
		for start < i && p.Dist-points[start+1].Dist >= 100 {
			start++
		}
		if run := p.Dist - points[start].Dist; run >= 100 {
			s.MaxGrade = math.Max(s.MaxGrade, (p.Ele-points[start].Ele)/run*100)
		}
	}
	s.DurationS = duration.Seconds()
	if s.DurationS <= 0 {
		s.DurationS, s.DurationEstimated = EstimateDuration(s.DistanceM, s.ElevationGainM), true
	}
	return s
}

// EstimateDuration is a touring pace: 20 km/h on the flat plus an hour per 600 m climbed.
// Close to Komoot's own times for a fit touring cyclist (81 km, 620 m: 5 h 6 against its 4 h 57).
func EstimateDuration(distanceM, gainM float64) float64 {
	return distanceM/20000*3600 + gainM/600*3600
}

func haversine(a, b Point) float64 {
	const earthRadius = 6371000.0
	rad := math.Pi / 180
	dLat, dLon := (b.Lat-a.Lat)*rad, (b.Lon-a.Lon)*rad
	h := math.Sin(dLat/2)*math.Sin(dLat/2) + math.Cos(a.Lat*rad)*math.Cos(b.Lat*rad)*math.Sin(dLon/2)*math.Sin(dLon/2)
	return 2 * earthRadius * math.Asin(math.Sqrt(h))
}
