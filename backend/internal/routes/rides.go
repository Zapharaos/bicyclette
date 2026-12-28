package routes

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"strings"
	"time"

	"github.com/Zapharaos/bicyclette/backend/internal/auth"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"go.uber.org/zap"
)

// RideInput is a finished ride as the ride screen sends it.
type RideInput struct {
	RouteID        uuid.UUID `json:"routeId" validate:"required"`
	StartedAt      time.Time `json:"startedAt" validate:"required"`
	DurationS      float64   `json:"durationS" validate:"required"`
	DistanceM      float64   `json:"distanceM" validate:"required"`
	ElevationGainM float64   `json:"elevationGainM" validate:"required"`
	AvgPowerW      float64   `json:"avgPowerW" validate:"required"`
	MaxPowerW      float64   `json:"maxPowerW" validate:"required"`
	AvgCadenceRpm  float64   `json:"avgCadenceRpm" validate:"required"`
	AvgHrBpm       float64   `json:"avgHrBpm" validate:"required"`
	MaxHrBpm       float64   `json:"maxHrBpm" validate:"required"`
	// Completed is true when the rider reached the finish.
	Completed bool `json:"completed" validate:"required"`
	// Samples, one a second: [unix seconds, lat, lon, ele, distance m, power W, cadence rpm, hr bpm, part].
	// Part is the step: it starts at 1 and grows at each pause the rider kept apart.
	Samples Samples `json:"samples"`
}

// Ride is a ride in the history.
type Ride struct {
	ID             uuid.UUID  `db:"id" json:"id" validate:"required"`
	RouteID        *uuid.UUID `db:"route_id" json:"routeId,omitempty"`
	RouteName      string     `db:"route_name" json:"routeName" validate:"required"`
	StartedAt      time.Time  `db:"started_at" json:"startedAt" validate:"required"`
	DurationS      float64    `db:"duration_s" json:"durationS" validate:"required"`
	DistanceM      float64    `db:"distance_m" json:"distanceM" validate:"required"`
	ElevationGainM float64    `db:"elevation_gain_m" json:"elevationGainM" validate:"required"`
	AvgSpeedKmh    float64    `db:"avg_speed_kmh" json:"avgSpeedKmh" validate:"required"`
	AvgPowerW      float64    `db:"avg_power_w" json:"avgPowerW" validate:"required"`
	MaxPowerW      float64    `db:"max_power_w" json:"maxPowerW" validate:"required"`
	AvgCadenceRpm  float64    `db:"avg_cadence_rpm" json:"avgCadenceRpm" validate:"required"`
	AvgHrBpm       float64    `db:"avg_hr_bpm" json:"avgHrBpm" validate:"required"`
	MaxHrBpm       float64    `db:"max_hr_bpm" json:"maxHrBpm" validate:"required"`
	Completed      bool       `db:"completed" json:"completed" validate:"required"`
	// Parts the ride was ridden in; 0 for rides recorded before samples were kept (no export).
	Parts int `db:"parts" json:"parts" validate:"required"`
}

const rideColumns = `id, route_id, route_name, started_at, duration_s, distance_m, elevation_gain_m, avg_speed_kmh, avg_power_w, max_power_w, avg_cadence_rpm, avg_hr_bpm, max_hr_bpm, completed, parts`

// maxRideBody fits a long day: 12 h of samples at about 70 bytes each.
const maxRideBody = 8 << 20

// valid rejects what a ride screen cannot produce: negative, non-finite or absurd numbers.
func (in RideInput) valid() bool {
	for _, v := range []float64{in.DurationS, in.DistanceM, in.ElevationGainM, in.AvgPowerW, in.MaxPowerW, in.AvgCadenceRpm, in.AvgHrBpm, in.MaxHrBpm} {
		if v < 0 || math.IsNaN(v) || math.IsInf(v, 0) || v > 1e7 {
			return false
		}
	}
	return in.Samples.valid() && in.DurationS >= 1 && !in.StartedAt.IsZero()
}

// ListRides answers the rider's rides, newest first, optionally on one route.
//
//	@Id			ListRides
//	@Summary	List my rides
//	@Tags		Rides
//	@Security	Session
//	@Produce	json
//	@Param		routeId	query	string	false	"Only rides on this route"
//	@Success	200	{array}	Ride
//	@Router		/api/v1/rides [get]
func (s *Store) ListRides(w http.ResponseWriter, r *http.Request) {
	userID, _ := auth.UserID(r.Context())
	v := []Ride{}
	var err error
	// shortcut: the latest 5000 only, no paging; add a ?before= cursor if someone rides that much.
	if q := r.URL.Query().Get("routeId"); q != "" {
		routeID, perr := uuid.Parse(q)
		if perr != nil {
			writeJSON(w, v)
			return
		}
		err = s.db.SelectContext(r.Context(), &v, `SELECT `+rideColumns+` FROM rides WHERE user_id = $1 AND route_id = $2 ORDER BY started_at DESC LIMIT 5000`, userID, routeID)
	} else {
		err = s.db.SelectContext(r.Context(), &v, `SELECT `+rideColumns+` FROM rides WHERE user_id = $1 ORDER BY started_at DESC LIMIT 5000`, userID)
	}
	if err != nil {
		zap.L().Error("routes.ListRides", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	writeJSON(w, v)
}

// FriendRide is a friend's ride, with who rode it. Their picture (up to 200 KB) is in the friends list, once.
type FriendRide struct {
	Ride
	RiderID   uuid.UUID `db:"rider_id" json:"riderId" validate:"required"`
	RiderName string    `db:"rider_name" json:"riderName" validate:"required"`
}

// ListFriendRides answers the friends' latest rides, newest first.
//
//	@Id			ListFriendRides
//	@Summary	List my friends' rides
//	@Tags		Rides
//	@Security	Session
//	@Produce	json
//	@Success	200	{array}	FriendRide
//	@Router		/api/v1/rides/friends [get]
func (s *Store) ListFriendRides(w http.ResponseWriter, r *http.Request) {
	userID, _ := auth.UserID(r.Context())
	v, err := s.FriendRides(r.Context(), userID)
	if err != nil {
		zap.L().Error("routes.ListFriendRides", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	writeJSON(w, v)
}

// friendIDs lists the friends of rider $1. Read once per query, unlike are_friends(), which runs for every ride.
const friendIDs = `(SELECT friend_id FROM friendships WHERE accepted AND user_id = $1
	UNION ALL SELECT user_id FROM friendships WHERE accepted AND friend_id = $1)`

func (s *Store) FriendRides(ctx context.Context, userID uuid.UUID) ([]FriendRide, error) {
	v := []FriendRide{}
	// shortcut: the latest 100 only, no paging; add a ?before= cursor if friends ride that much.
	err := s.db.SelectContext(ctx, &v, `SELECT `+prefixed("r.", rideColumns)+`, u.id AS rider_id, u.display_name AS rider_name
		FROM rides r JOIN users u ON u.id = r.user_id
		WHERE r.user_id IN `+friendIDs+` ORDER BY r.started_at DESC LIMIT 100`, userID)
	return v, err
}

// prefixed qualifies each of a comma-separated column list with a table alias.
func prefixed(alias, columns string) string {
	return alias + strings.ReplaceAll(columns, ", ", ", "+alias)
}

// SaveRide stores a finished ride on one of the rider's routes.
//
//	@Id			SaveRide
//	@Summary	Save a finished ride
//	@Tags		Rides
//	@Security	Session
//	@Accept		json
//	@Produce	json
//	@Param		ride	body	RideInput	true	"The ride"
//	@Success	200	{object}	Ride
//	@Failure	400	"Invalid ride"
//	@Failure	404	"No such route"
//	@Router		/api/v1/rides [post]
func (s *Store) SaveRide(w http.ResponseWriter, r *http.Request) {
	var in RideInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxRideBody)).Decode(&in); err != nil || !in.valid() {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	userID, _ := auth.UserID(r.Context())
	v, err := s.createRide(r.Context(), userID, in)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		w.WriteHeader(http.StatusNotFound)
	case err != nil:
		zap.L().Error("routes.SaveRide", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
	default:
		s.endLive(userID)
		writeJSON(w, v)
	}
}

// DeleteRide removes one of the rider's rides.
//
//	@Id			DeleteRide
//	@Summary	Delete a ride
//	@Tags		Rides
//	@Security	Session
//	@Param		id	path	string	true	"Ride id"
//	@Success	204
//	@Failure	404	"No such ride"
//	@Router		/api/v1/rides/{id} [delete]
func (s *Store) DeleteRide(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	userID, _ := auth.UserID(r.Context())
	switch err := s.RemoveRide(r.Context(), userID, id); {
	case errors.Is(err, sql.ErrNoRows):
		w.WriteHeader(http.StatusNotFound)
	case err != nil:
		zap.L().Error("routes.DeleteRide", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

// RemoveRide deletes the rider's ride; sql.ErrNoRows when they have no such ride.
func (s *Store) RemoveRide(ctx context.Context, userID, id uuid.UUID) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM rides WHERE id = $1 AND user_id = $2`, id, userID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return sql.ErrNoRows
	}
	return nil
}

// createRide answers sql.ErrNoRows when the rider has no such route.
func (s *Store) createRide(ctx context.Context, userID uuid.UUID, in RideInput) (Ride, error) {
	var v Ride
	err := s.db.GetContext(ctx, &v, `INSERT INTO rides (user_id, route_id, route_name, started_at, duration_s, distance_m, elevation_gain_m, avg_speed_kmh, avg_power_w, max_power_w, avg_cadence_rpm, avg_hr_bpm, max_hr_bpm, completed, samples, parts)
		SELECT $1, id, name, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15 FROM routes WHERE id = $2 AND user_id = $1
		RETURNING `+rideColumns,
		userID, in.RouteID, in.StartedAt, in.DurationS, in.DistanceM, in.ElevationGainM, in.DistanceM/in.DurationS*3.6,
		in.AvgPowerW, in.MaxPowerW, in.AvgCadenceRpm, in.AvgHrBpm, in.MaxHrBpm, in.Completed, in.Samples, in.Samples.parts())
	return v, err
}
