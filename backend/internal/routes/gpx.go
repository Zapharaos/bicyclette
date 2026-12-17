// Package routes keeps the routes a rider imports from GPX: the track, its stats and its elevation profile.
package routes

import (
	"encoding/xml"
	"errors"
	"io"
	"math"
	"strings"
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
}

// ErrNoTrack means the file held fewer than two points with an elevation.
var ErrNoTrack = errors.New("no track in the GPX file")

type gpxPoint struct {
	Lat float64  `xml:"lat,attr"`
	Lon float64  `xml:"lon,attr"`
	Ele *float64 `xml:"ele"`
}

type gpxFile struct {
	Metadata struct {
		Name string `xml:"name"`
	} `xml:"metadata"`
	Tracks []struct {
		Name     string `xml:"name"`
		Segments []struct {
			Points []gpxPoint `xml:"trkpt"`
		} `xml:"trkseg"`
	} `xml:"trk"`
	Routes []struct {
		Name   string     `xml:"name"`
		Points []gpxPoint `xml:"rtept"`
	} `xml:"rte"`
}

// ParseGPX reads the tracks (or, failing that, the planned routes) of a GPX file as one line.
// Points without an elevation are skipped: the trainer needs the slope.
func ParseGPX(r io.Reader) (name string, points []Point, err error) {
	var f gpxFile
	if err := xml.NewDecoder(r).Decode(&f); err != nil {
		return "", nil, err
	}
	var raw []gpxPoint
	name = f.Metadata.Name
	for _, t := range f.Tracks {
		if name == "" {
			name = t.Name
		}
		for _, s := range t.Segments {
			raw = append(raw, s.Points...)
		}
	}
	if len(raw) == 0 {
		for _, rt := range f.Routes {
			if name == "" {
				name = rt.Name
			}
			raw = append(raw, rt.Points...)
		}
	}
	for _, p := range raw {
		if p.Ele == nil || p.Lat < -90 || p.Lat > 90 || p.Lon < -180 || p.Lon > 180 {
			continue
		}
		pt := Point{Lat: p.Lat, Lon: p.Lon, Ele: *p.Ele}
		if n := len(points); n > 0 {
			pt.Dist = points[n-1].Dist + haversine(points[n-1], pt)
		}
		points = append(points, pt)
	}
	if len(points) < 2 {
		return "", nil, ErrNoTrack
	}
	return strings.TrimSpace(name), points, nil
}

// ComputeStats sums up points (at least one).
func ComputeStats(points []Point) Stats {
	s := Stats{DistanceM: points[len(points)-1].Dist, MinElevationM: points[0].Ele, MaxElevationM: points[0].Ele}
	// GPS elevation jitters: count a climb or descent only once it passes 3 m, or noise adds up to hundreds of metres.
	const hysteresis = 3.0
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
	return s
}

func haversine(a, b Point) float64 {
	const earthRadius = 6371000.0
	rad := math.Pi / 180
	dLat, dLon := (b.Lat-a.Lat)*rad, (b.Lon-a.Lon)*rad
	h := math.Sin(dLat/2)*math.Sin(dLat/2) + math.Cos(a.Lat*rad)*math.Cos(b.Lat*rad)*math.Sin(dLon/2)*math.Sin(dLon/2)
	return 2 * earthRadius * math.Asin(math.Sqrt(h))
}
