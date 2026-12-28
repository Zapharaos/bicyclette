package routes

import (
	"database/sql"
	"errors"
	"net/http"
	"time"

	"github.com/Zapharaos/bicyclette/backend/internal/auth"
	"github.com/google/uuid"
	"go.uber.org/zap"
)

// statsPeriods is how many periods the series covers, the current one included.
var statsPeriods = map[string]int{"week": 12, "month": 12, "year": 5}

// Totals adds up rides. Unfinished rides count: the effort was real.
type Totals struct {
	Rides          int     `db:"rides" json:"rides" validate:"required"`
	DistanceM      float64 `db:"distance_m" json:"distanceM" validate:"required"`
	DurationS      float64 `db:"duration_s" json:"durationS" validate:"required"`
	ElevationGainM float64 `db:"elevation_gain_m" json:"elevationGainM" validate:"required"`
	// Completed counts the rides that reached the route's finish.
	Completed int `db:"completed" json:"completed" validate:"required"`
}

// PeriodTotals is one week (starting Monday), month or year of the series.
type PeriodTotals struct {
	// Start is the first day of the period, YYYY-MM-DD in the rider's time zone.
	Start string `db:"start" json:"start" validate:"required"`
	Totals
}

// RouteTotals is how a rider did on one route. Rides keep the route's name after it is deleted.
type RouteTotals struct {
	RouteID   *uuid.UUID `db:"route_id" json:"routeId,omitempty"`
	RouteName string     `db:"route_name" json:"routeName" validate:"required"`
	Rides     int        `db:"rides" json:"rides" validate:"required"`
	Completed int        `db:"completed" json:"completed" validate:"required"`
	// BestDurationS is the fastest completed ride; absent when none reached the finish.
	BestDurationS *float64 `db:"best_duration_s" json:"bestDurationS,omitempty"`
}

// Bests are the rider's record rides; each is absent until there is a ride.
type Bests struct {
	Longest       *Ride `json:"longest,omitempty"`
	MostElevation *Ride `json:"mostElevation,omitempty"`
	AvgPower      *Ride `json:"avgPower,omitempty"`
	AvgSpeed      *Ride `json:"avgSpeed,omitempty"`
}

// RideStats is everything the statistics tab shows.
type RideStats struct {
	AllTime Totals `json:"allTime" validate:"required"`
	// Series has the last 12 weeks or months, or 5 years, oldest first; the last is the current one.
	Series []PeriodTotals `json:"series" validate:"required"`
	Bests  Bests          `json:"bests" validate:"required"`
	Routes []RouteTotals  `json:"routes" validate:"required"`
}

// statsQuery reads ?period=week|month|year (default week) and ?tz= (an IANA zone, default UTC).
func statsQuery(r *http.Request) (period, tz string, ok bool) {
	q := r.URL.Query()
	period, tz = q.Get("period"), q.Get("tz")
	if period == "" {
		period = "week"
	}
	if tz == "" {
		tz = "UTC"
	}
	// "Local" is valid for Go but unknown to Postgres.
	if _, err := time.LoadLocation(tz); err != nil || tz == "Local" {
		return "", "", false
	}
	_, known := statsPeriods[period]
	return period, tz, known
}

const totalsColumns = `count(*) AS rides, coalesce(sum(distance_m), 0) AS distance_m, coalesce(sum(duration_s), 0) AS duration_s,
	coalesce(sum(elevation_gain_m), 0) AS elevation_gain_m, count(*) FILTER (WHERE completed) AS completed`

// GetRideStats answers the rider's own totals, series, bests and per-route figures.
//
//	@Id			GetRideStats
//	@Summary	My ride statistics
//	@Tags		Rides
//	@Security	Session
//	@Produce	json
//	@Param		period	query	string	false	"week (default, starts Monday), month or year"
//	@Param		tz		query	string	false	"IANA time zone for period boundaries, default UTC"
//	@Success	200	{object}	RideStats
//	@Failure	400	"Invalid period or time zone"
//	@Router		/api/v1/rides/stats [get]
func (s *Store) GetRideStats(w http.ResponseWriter, r *http.Request) {
	userID, _ := auth.UserID(r.Context())
	period, tz, ok := statsQuery(r)
	if !ok {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	ctx := r.Context()
	v := RideStats{Series: []PeriodTotals{}, Routes: []RouteTotals{}}

	err := s.db.GetContext(ctx, &v.AllTime, `SELECT `+totalsColumns+` FROM rides WHERE user_id = $1`, userID)
	if err == nil {
		// date_trunc('week') starts weeks on Monday. Empty periods come back as zeros.
		err = s.db.SelectContext(ctx, &v.Series, `
			SELECT to_char(b.start, 'YYYY-MM-DD') AS start, count(r.id) AS rides,
				coalesce(sum(r.distance_m), 0) AS distance_m, coalesce(sum(r.duration_s), 0) AS duration_s,
				coalesce(sum(r.elevation_gain_m), 0) AS elevation_gain_m, count(r.id) FILTER (WHERE r.completed) AS completed
			FROM generate_series(
				date_trunc($2, now() AT TIME ZONE $3) - ($4 - 1) * ('1 ' || $2)::interval,
				date_trunc($2, now() AT TIME ZONE $3),
				('1 ' || $2)::interval) AS b(start)
			LEFT JOIN rides r ON r.user_id = $1 AND date_trunc($2, r.started_at AT TIME ZONE $3) = b.start
			GROUP BY b.start ORDER BY b.start`, userID, period, tz, statsPeriods[period])
	}
	if err == nil {
		err = s.db.SelectContext(ctx, &v.Routes, `
			SELECT route_id, route_name, count(*) AS rides, count(*) FILTER (WHERE completed) AS completed,
				min(duration_s) FILTER (WHERE completed) AS best_duration_s
			FROM rides WHERE user_id = $1
			GROUP BY route_id, route_name ORDER BY count(*) DESC, route_name`, userID)
	}
	for _, b := range []struct {
		dst    **Ride
		column string
	}{{&v.Bests.Longest, "distance_m"}, {&v.Bests.MostElevation, "elevation_gain_m"}, {&v.Bests.AvgPower, "avg_power_w"}, {&v.Bests.AvgSpeed, "avg_speed_kmh"}} {
		if err != nil {
			break
		}
		var ride Ride
		// column comes from the fixed list above, never from the request.
		err = s.db.GetContext(ctx, &ride, `SELECT `+rideColumns+` FROM rides WHERE user_id = $1 AND `+b.column+` > 0 ORDER BY `+b.column+` DESC, started_at LIMIT 1`, userID)
		if err == nil {
			*b.dst = &ride
		} else if errors.Is(err, sql.ErrNoRows) {
			err = nil
		}
	}
	if err != nil {
		zap.L().Error("routes.GetRideStats", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	writeJSON(w, v)
}
