package routes

import (
	"net/http/httptest"
	"testing"
)

func TestStatsQuery(t *testing.T) {
	for _, c := range []struct {
		query, period, tz string
		ok                bool
	}{
		{"", "week", "UTC", true},
		{"?period=month&tz=Europe/Paris", "month", "Europe/Paris", true},
		{"?period=year", "year", "UTC", true},
		{"?period=day", "", "", false},
		{"?tz=Mars/Olympus", "", "", false},
		{"?tz=Local", "", "", false},
		{"?period=week%27%3B--", "", "", false},
	} {
		period, tz, ok := statsQuery(httptest.NewRequest("GET", "/api/v1/rides/stats"+c.query, nil))
		if ok != c.ok || (ok && (period != c.period || tz != c.tz)) {
			t.Errorf("%q: got %q %q %v", c.query, period, tz, ok)
		}
	}
}
