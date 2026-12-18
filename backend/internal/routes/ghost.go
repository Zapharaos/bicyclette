package routes

import (
	"context"
	"database/sql"
	"errors"
	"net/http"

	"github.com/Zapharaos/bicyclette/backend/internal/auth"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"go.uber.org/zap"
)

// maxPauseS: samples come once a second while riding; a longer gap is a pause, not riding time.
const maxPauseS = 2

// Ghost is a recorded ride to race: where it was after each second of riding.
type Ghost struct {
	FriendRide
	// Track holds [moving seconds, distance m] pairs, one a second.
	Track [][2]float64 `json:"track" validate:"required"`
}

// ghostTrack turns samples into [moving seconds, distance] pairs, pauses left out.
func ghostTrack(s Samples) [][2]float64 {
	out := make([][2]float64, 0, len(s))
	moving := 0.0
	for i, smp := range s {
		if i > 0 {
			moving += min(smp[0]-s[i-1][0], maxPauseS)
		}
		out = append(out, [2]float64{moving, smp[4]})
	}
	return out
}

// sameRoadRides: rides by the rider or a friend on the road of route $2, the original or any copy.
const sameRoadRides = `FROM rides r
	JOIN users u ON u.id = r.user_id
	JOIN routes rr ON rr.id = r.route_id
	JOIN routes me ON me.id = $2 AND (me.user_id = $1 OR are_friends(me.user_id, $1))
	WHERE COALESCE(rr.source_route_id, rr.id) = COALESCE(me.source_route_id, me.id)
	  AND (r.user_id = $1 OR are_friends(r.user_id, $1)) AND r.parts > 0`

func (s *Store) Ghosts(ctx context.Context, userID, routeID uuid.UUID) ([]FriendRide, error) {
	v := []FriendRide{}
	err := s.db.SelectContext(ctx, &v, `SELECT `+prefixed("r.", rideColumns)+`, u.id AS rider_id, u.display_name AS rider_name, u.avatar_url AS rider_avatar_url
		`+sameRoadRides+` ORDER BY r.completed DESC, r.duration_s LIMIT 20`, userID, routeID)
	return v, err
}

// Ghost answers sql.ErrNoRows unless the ride is the rider's or a friend's.
func (s *Store) Ghost(ctx context.Context, userID, rideID uuid.UUID) (Ghost, error) {
	var row struct {
		FriendRide
		Samples Samples `db:"samples"`
	}
	err := s.db.GetContext(ctx, &row, `SELECT `+prefixed("r.", rideColumns)+`, r.samples, u.id AS rider_id, u.display_name AS rider_name, u.avatar_url AS rider_avatar_url
		FROM rides r JOIN users u ON u.id = r.user_id
		WHERE r.id = $2 AND (r.user_id = $1 OR are_friends(r.user_id, $1))`, userID, rideID)
	return Ghost{FriendRide: row.FriendRide, Track: ghostTrack(row.Samples)}, err
}

// ListGhosts answers the rides that can be raced on a route: the rider's and friends', on it or a copy, fastest finishes first.
//
//	@Id			ListGhosts
//	@Summary	List rides to race as a ghost on a route
//	@Tags		Rides
//	@Security	Bearer
//	@Produce	json
//	@Param		id	path	string	true	"Route id"
//	@Success	200	{array}	FriendRide
//	@Router		/api/v1/routes/{id}/ghosts [get]
func (s *Store) ListGhosts(w http.ResponseWriter, r *http.Request) {
	routeID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeJSON(w, []FriendRide{})
		return
	}
	userID, _ := auth.UserID(r.Context())
	v, err := s.Ghosts(r.Context(), userID, routeID)
	if err != nil {
		zap.L().Error("routes.Ghosts", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	writeJSON(w, v)
}

// GetGhost answers a ride's track to race against.
//
//	@Id			GetGhost
//	@Summary	Get a ride as a ghost
//	@Tags		Rides
//	@Security	Bearer
//	@Produce	json
//	@Param		id	path	string	true	"Ride id"
//	@Success	200	{object}	Ghost
//	@Failure	404	"No such ride among yours and friends'"
//	@Router		/api/v1/rides/{id}/ghost [get]
func (s *Store) GetGhost(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	userID, _ := auth.UserID(r.Context())
	v, err := s.Ghost(r.Context(), userID, id)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		w.WriteHeader(http.StatusNotFound)
	case err != nil:
		zap.L().Error("routes.Ghost", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
	default:
		writeJSON(w, v)
	}
}
