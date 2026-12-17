package routes

import (
	"errors"
	"math"
	"strings"
	"testing"
)

// 0.001° of latitude is about 111.2 m.
const track = `<?xml version="1.0"?>
<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1">
  <trk><name>Col test</name><trkseg>
    <trkpt lat="45.000" lon="6.0"><ele>100</ele></trkpt>
    <trkpt lat="45.001" lon="6.0"><ele>101</ele></trkpt>
    <trkpt lat="45.002" lon="6.0"><ele>110</ele></trkpt>
    <trkpt lat="45.0025" lon="6.0"></trkpt>
    <trkpt lat="45.003" lon="6.0"><ele>105</ele></trkpt>
  </trkseg></trk>
</gpx>`

func TestParseGPX(t *testing.T) {
	name, points, err := ParseGPX(strings.NewReader(track))
	if err != nil {
		t.Fatal(err)
	}
	if name != "Col test" || len(points) != 4 {
		t.Fatalf("name %q, %d points", name, len(points))
	}
	if d := points[3].Dist; math.Abs(d-333.6) > 1 {
		t.Fatalf("distance %.1f m, want about 333.6", d)
	}
	s := ComputeStats(points)
	// 100 → 101 stays under the 3 m threshold, then 101 → 110 counts from 100.
	if s.ElevationGainM != 10 || s.ElevationLossM != 5 || s.MinElevationM != 100 || s.MaxElevationM != 110 {
		t.Fatalf("stats %+v", s)
	}
	if math.Abs(s.MaxGrade-8.1) > 0.1 { // 9 m over 111 m
		t.Fatalf("max grade %.2f", s.MaxGrade)
	}
}

func TestParseGPXRouteOnlyAndEmpty(t *testing.T) {
	rte := `<gpx><rte><name>Plan</name><rtept lat="1" lon="1"><ele>0</ele></rtept><rtept lat="1.001" lon="1"><ele>0</ele></rtept></rte></gpx>`
	if name, pts, err := ParseGPX(strings.NewReader(rte)); err != nil || name != "Plan" || len(pts) != 2 {
		t.Fatalf("%q %d %v", name, len(pts), err)
	}
	if _, _, err := ParseGPX(strings.NewReader(`<gpx><trk><trkseg/></trk></gpx>`)); !errors.Is(err, ErrNoTrack) {
		t.Fatalf("want ErrNoTrack, got %v", err)
	}
	if _, _, err := ParseGPX(strings.NewReader(`not xml`)); err == nil {
		t.Fatal("want an error")
	}
}
