package routes

import (
	"encoding/json"
	"net/http"
	"time"

	"github.com/Zapharaos/bicyclette/backend/internal/auth"
	"github.com/google/uuid"
)

// liveStaleAfter: a ride whose screen has not posted for this long is no longer being ridden.
const liveStaleAfter = 15 * time.Second

// LiveRideInput is the ride as the screen riding it shares it, once a second.
type LiveRideInput struct {
	RouteID      uuid.UUID `json:"routeId" validate:"required"`
	StartedAt    time.Time `json:"startedAt" validate:"required"`
	DistanceM    float64   `json:"distanceM" validate:"required"`
	ElapsedS     float64   `json:"elapsedS" validate:"required"`
	SpeedMs      float64   `json:"speedMs" validate:"required"`
	PowerW       float64   `json:"powerW" validate:"required"`
	CadenceRpm   float64   `json:"cadenceRpm" validate:"required"`
	HeartRateBpm float64   `json:"heartRateBpm" validate:"required"`
	// Running is false while paused.
	Running  bool `json:"running" validate:"required"`
	Finished bool `json:"finished" validate:"required"`
}

// LiveRide is the rider's ride right now, for their other devices.
type LiveRide struct {
	LiveRideInput
	// AgeS is how long ago the riding screen shared it, so a follower can move the rider on.
	AgeS float64 `json:"ageS" validate:"required"`
}

// shortcut: live rides are in this process only, like group-ride positions; move both to Redis or Postgres if the backend ever runs more than one replica.
type liveEntry struct {
	LiveRideInput
	at time.Time
}

func (in LiveRideInput) valid() bool {
	for _, v := range []float64{in.DistanceM, in.ElapsedS, in.SpeedMs, in.PowerW, in.CadenceRpm, in.HeartRateBpm} {
		if v < 0 || v > 1e7 {
			return false
		}
	}
	return in.RouteID != uuid.Nil && !in.StartedAt.IsZero()
}

func (s *Store) shareLive(userID uuid.UUID, in LiveRideInput, at time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.live[userID] = liveEntry{in, at}
}

func (s *Store) endLive(userID uuid.UUID) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.live, userID)
}

func (s *Store) liveRide(userID uuid.UUID, now time.Time) (LiveRide, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	e, ok := s.live[userID]
	age := now.Sub(e.at)
	if !ok || age > liveStaleAfter {
		delete(s.live, userID)
		return LiveRide{}, false
	}
	return LiveRide{LiveRideInput: e.LiveRideInput, AgeS: age.Seconds()}, true
}

// ShareLiveRide keeps the ride being ridden, for the rider's other devices to follow.
//
//	@Id			ShareLiveRide
//	@Summary	Share the ride I am riding with my other devices
//	@Tags		Rides
//	@Security	Bearer
//	@Accept		json
//	@Param		ride	body	LiveRideInput	true	"The ride right now"
//	@Success	204
//	@Failure	400	"Invalid ride"
//	@Router		/api/v1/rides/live [put]
func (s *Store) ShareLiveRide(w http.ResponseWriter, r *http.Request) {
	var in LiveRideInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&in); err != nil || !in.valid() {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	userID, _ := auth.UserID(r.Context())
	s.shareLive(userID, in, time.Now())
	w.WriteHeader(http.StatusNoContent)
}

// GetLiveRide answers the ride the rider is riding on another device.
//
//	@Id			GetLiveRide
//	@Summary	Get the ride I am riding on another device
//	@Tags		Rides
//	@Security	Bearer
//	@Produce	json
//	@Success	200	{object}	LiveRide
//	@Success	204	"Not riding"
//	@Router		/api/v1/rides/live [get]
func (s *Store) GetLiveRide(w http.ResponseWriter, r *http.Request) {
	userID, _ := auth.UserID(r.Context())
	v, ok := s.liveRide(userID, time.Now())
	if !ok {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	writeJSON(w, v)
}
