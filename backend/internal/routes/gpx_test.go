package routes

import (
	"errors"
	"math"
	"strings"
	"testing"
	"time"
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
	name, points, duration, err := ParseGPX(strings.NewReader(track))
	if err != nil {
		t.Fatal(err)
	}
	if name != "Col test" || len(points) != 4 {
		t.Fatalf("name %q, %d points", name, len(points))
	}
	if d := points[3].Dist; math.Abs(d-333.6) > 1 {
		t.Fatalf("distance %.1f m, want about 333.6", d)
	}
	if duration != 0 {
		t.Fatalf("duration %v from a file without times", duration)
	}
	s := ComputeStats(points, duration)
	if !s.DurationEstimated || s.DurationS != EstimateDuration(s.DistanceM, 10) {
		t.Fatalf("estimate %+v", s)
	}
	// 100 → 101 → 110 up, 110 → 105 down.
	if s.ElevationGainM != 10 || s.ElevationLossM != 5 || s.MinElevationM != 100 || s.MaxElevationM != 110 {
		t.Fatalf("stats %+v", s)
	}
	if math.Abs(s.MaxGrade-8.1) > 0.1 { // 9 m over 111 m
		t.Fatalf("max grade %.2f", s.MaxGrade)
	}
}

func TestParseGPXRouteOnlyAndEmpty(t *testing.T) {
	rte := `<gpx><rte><name>Plan</name><rtept lat="1" lon="1"><ele>0</ele></rtept><rtept lat="1.001" lon="1"><ele>0</ele></rtept></rte></gpx>`
	if name, pts, _, err := ParseGPX(strings.NewReader(rte)); err != nil || name != "Plan" || len(pts) != 2 {
		t.Fatalf("%q %d %v", name, len(pts), err)
	}
	if _, _, _, err := ParseGPX(strings.NewReader(`<gpx><trk><trkseg/></trk></gpx>`)); !errors.Is(err, ErrNoTrack) {
		t.Fatalf("want ErrNoTrack, got %v", err)
	}
	if _, _, _, err := ParseGPX(strings.NewReader(`not xml`)); err == nil {
		t.Fatal("want an error")
	}
}

// Reading the path of each element made the time grow with the square of the depth: a minute for 400 KB.
func TestParseGPXRefusesDeepNesting(t *testing.T) {
	start := time.Now()
	if _, _, _, err := ParseGPX(strings.NewReader("<gpx>" + strings.Repeat("<a>", 1_000_000))); err == nil {
		t.Fatal("want an error")
	}
	if d := time.Since(start); d > time.Second {
		t.Fatalf("refused after %v", d)
	}
}

func TestParseGPXPlannedTime(t *testing.T) {
	timed := `<gpx><trk><trkseg>
		<trkpt lat="1" lon="1"><ele>0</ele><time>2026-04-16T17:28:15Z</time></trkpt>
		<trkpt lat="1.001" lon="1"><ele>0</ele><time>2026-04-16T22:25:33Z</time></trkpt>
	</trkseg></trk></gpx>`
	_, pts, duration, err := ParseGPX(strings.NewReader(timed))
	if err != nil || duration != 4*time.Hour+57*time.Minute+18*time.Second {
		t.Fatalf("%v %v", duration, err)
	}
	if s := ComputeStats(pts, duration); s.DurationEstimated || s.DurationS != duration.Seconds() {
		t.Fatalf("%+v", s)
	}
}

func TestMakePreview(t *testing.T) {
	pts := make([]Point, 250)
	for i := range pts {
		pts[i] = Point{Lat: float64(i)}
	}
	p := MakePreview(pts, 100)
	// Every second point (0, 2, … 248) and the last one.
	if len(p) != 126 || p[0][0] != 0 || p[len(p)-1][0] != 249 {
		t.Fatalf("%d points, %v … %v", len(p), p[0], p[len(p)-1])
	}
	if p := MakePreview(pts[:2], 100); len(p) != 2 {
		t.Fatalf("%v", p)
	}
}

// Values JSON cannot carry, or that make the climbing infinite, are left out like points without an elevation.
func TestParseGPXImpossiblePoints(t *testing.T) {
	pt := func(lat, ele string) string { return `<trkpt lat="` + lat + `" lon="6"><ele>` + ele + `</ele></trkpt>` }
	bad := pt("45", "1e308") + pt("45", "-1e308") + pt("45", "NaN") + pt("45", "Inf") + pt("NaN", "10")
	_, pts, _, err := ParseGPX(strings.NewReader(`<gpx><trk><trkseg>` + pt("45", "100") + bad + pt("45.01", "110") + `</trkseg></trk></gpx>`))
	if err != nil || len(pts) != 2 {
		t.Fatalf("%d points, %v", len(pts), err)
	}
	if s := ComputeStats(pts, 0); s.ElevationGainM != 10 || s.MaxElevationM != 110 {
		t.Fatalf("stats %+v", s)
	}
}

func TestParseGPXTooLong(t *testing.T) {
	file := func(n int) *strings.Reader {
		return strings.NewReader(`<gpx><trk><trkseg>` + strings.Repeat(`<trkpt lat="1" lon="1"><ele>1</ele></trkpt>`, n) + `</trkseg></trk></gpx>`)
	}
	if _, pts, _, err := ParseGPX(file(maxPoints)); err != nil || len(pts) != maxPoints {
		t.Fatalf("%d points, %v", len(pts), err)
	}
	if _, _, _, err := ParseGPX(file(maxPoints + 1)); !errors.Is(err, ErrTooLong) {
		t.Fatalf("want ErrTooLong, got %v", err)
	}
}

// Several tracks and segments make one line; the file's own name wins; extensions are ignored.
func TestParseGPXStructure(t *testing.T) {
	seg := `<trkseg><trkpt lat="1" lon="1"><ele>1</ele><extensions><name>x</name><power>200</power></extensions></trkpt></trkseg>`
	for in, want := range map[string]string{
		`<gpx><metadata><author><name>Me</name></author><name>File</name></metadata><trk><name>A</name>` + seg + seg + `</trk></gpx>`: "File",
		`<gpx><trk>` + seg + `</trk><trk><name>B</name>` + seg + `</trk><rte><name>R</name></rte></gpx>`:                              "B",
	} {
		if name, pts, _, err := ParseGPX(strings.NewReader(in)); err != nil || name != want || len(pts) != 2 {
			t.Fatalf("%q, %d points, %v; want %q", name, len(pts), err, want)
		}
	}
	if _, _, _, err := ParseGPX(strings.NewReader(`<gpx><trk>` + seg)); err == nil {
		t.Fatal("a cut file was accepted")
	}
}
