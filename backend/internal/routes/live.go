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

// liveHeldFor: a screen that shared this recently keeps the ride, unless another one has a better claim.
const liveHeldFor = 5 * time.Second

// liveFollowedFor: a following screen that asked this recently is still open. It asks twice a second.
const liveFollowedFor = 5 * time.Second

// LiveRival is a ghost or a friend on the road, as the riding screen draws them.
type LiveRival struct {
	ID   string `json:"id" validate:"required"`
	Name string `json:"name" validate:"required"`
	// Distance along the route, in metres.
	Distance float64 `json:"distance" validate:"required"`
	Ghost    bool    `json:"ghost" validate:"required"`
	Moving   bool    `json:"moving" validate:"required"`
	Color    string  `json:"color" validate:"required"`
}

// maxLiveRivals: a group ride invites 50 friends at most, and there is one ghost.
const maxLiveRivals = 52

// LiveRideInput is the ride as the screen riding it shares it (often only while followed), from the moment its route is open.
type LiveRideInput struct {
	// ScreenID tells the rider's screens apart: one of them rides, the others follow it.
	ScreenID     string    `json:"screenId" validate:"required"`
	RouteID      uuid.UUID `json:"routeId" validate:"required"`
	RouteName    string    `json:"routeName" validate:"required"`
	DistanceM    float64   `json:"distanceM" validate:"required"`
	ElapsedS     float64   `json:"elapsedS" validate:"required"`
	SpeedMs      float64   `json:"speedMs" validate:"required"`
	PowerW       float64   `json:"powerW" validate:"required"`
	CadenceRpm   float64   `json:"cadenceRpm" validate:"required"`
	HeartRateBpm float64   `json:"heartRateBpm" validate:"required"`
	Gear         int       `json:"gear" validate:"required"`
	ClimbedM     float64   `json:"climbedM" validate:"required"`
	// Step grows at each pause, from 1.
	Step int `json:"step" validate:"required"`
	// FtpW and MaxHrBpm are the rider's, kept on the riding screen, for the zones.
	FtpW     float64     `json:"ftpW" validate:"required"`
	MaxHrBpm float64     `json:"maxHrBpm" validate:"required"`
	Rivals   []LiveRival `json:"rivals" validate:"required"`
	// Trainer is true while a trainer is paired to this screen.
	Trainer bool `json:"trainer" validate:"required"`
	// CanStart is false in a group ride until its host starts it.
	CanStart bool `json:"canStart" validate:"required"`
	// Running is false while paused, and before the start (elapsedS is 0 then).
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
	// followedAt is when a following screen last asked for it.
	followedAt time.Time
	// actions asked by the other devices, until the riding screen picks them up.
	actions []string
}

// LiveCommandInput is a button pressed on a following device.
type LiveCommandInput struct {
	// Action is one of easier, harder (gears), pause, resume (or start), end.
	Action string `json:"action" validate:"required"`
}

// LiveCommands are the actions asked since the riding screen last shared, oldest first.
type LiveCommands struct {
	Actions []string `json:"actions" validate:"required"`
	// Followed is true while a following screen is open: share often. Otherwise now and then is enough.
	Followed bool `json:"followed" validate:"required"`
}

// maxLiveActions waiting: more than anyone presses between two shares.
const maxLiveActions = 20

func (in LiveRideInput) valid() bool {
	for _, v := range []float64{in.DistanceM, in.ElapsedS, in.SpeedMs, in.PowerW, in.CadenceRpm, in.HeartRateBpm, float64(in.Gear), in.ClimbedM, float64(in.Step), in.FtpW, in.MaxHrBpm} {
		if v < 0 || v > 1e7 {
			return false
		}
	}
	for _, r := range in.Rivals {
		if r.Distance < 0 || r.Distance > 1e7 {
			return false
		}
	}
	return in.Rivals != nil && len(in.Rivals) <= maxLiveRivals && in.RouteID != uuid.Nil && in.ScreenID != "" && len(in.ScreenID) <= 64
}

// claim ranks the rider's screens when several have a route open: the one with the trainer rides, then the one moving.
func (in LiveRideInput) claim() int {
	n := 0
	if in.Trainer {
		n += 2
	}
	if in.Running {
		n++
	}
	return n
}

// shareLive keeps the ride and hands over the actions waiting for it, each only once.
// Another screen that already holds the ride keeps it: this one then has nothing to do.
func (s *Store) shareLive(userID uuid.UUID, in LiveRideInput, at time.Time) LiveCommands {
	s.mu.Lock()
	defer s.mu.Unlock()
	actions := []string{}
	e := s.live[userID]
	if e.ScreenID != in.ScreenID && at.Sub(e.at) <= liveHeldFor && in.claim() <= e.claim() {
		return LiveCommands{Actions: actions}
	}
	if e.ScreenID == in.ScreenID && at.Sub(e.at) <= liveStaleAfter {
		actions = append(actions, e.actions...)
	}
	s.live[userID] = liveEntry{LiveRideInput: in, at: at, followedAt: e.followedAt}
	return LiveCommands{Actions: actions, Followed: at.Sub(e.followedAt) <= liveFollowedFor}
}

// commandLive answers false when the rider is not riding.
func (s *Store) commandLive(userID uuid.UUID, action string, now time.Time) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	e, ok := s.live[userID]
	if !ok || now.Sub(e.at) > liveStaleAfter {
		return false
	}
	if len(e.actions) < maxLiveActions {
		e.actions = append(e.actions, action)
		s.live[userID] = e
	}
	return true
}

func (s *Store) endLive(userID uuid.UUID) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.live, userID)
}

func (s *Store) liveRide(userID uuid.UUID, now time.Time, follow bool) (LiveRide, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	e, ok := s.live[userID]
	age := now.Sub(e.at)
	if !ok || age > liveStaleAfter {
		delete(s.live, userID)
		return LiveRide{}, false
	}
	if follow {
		e.followedAt = now
		s.live[userID] = e
	}
	return LiveRide{LiveRideInput: e.LiveRideInput, AgeS: age.Seconds()}, true
}

// ShareLiveRide keeps the ride being ridden, for the rider's other devices to follow, and answers what they asked for.
//
//	@Id			ShareLiveRide
//	@Summary	Share the ride I am riding with my other devices
//	@Tags		Rides
//	@Security	Session
//	@Accept		json
//	@Produce	json
//	@Param		ride	body	LiveRideInput	true	"The ride right now"
//	@Success	200	{object}	LiveCommands
//	@Failure	400	"Invalid ride"
//	@Router		/api/v1/rides/live [put]
func (s *Store) ShareLiveRide(w http.ResponseWriter, r *http.Request) {
	var in LiveRideInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&in); err != nil || !in.valid() {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	userID, _ := auth.UserID(r.Context())
	writeJSON(w, s.shareLive(userID, in, time.Now()))
}

// CommandLiveRide passes a button pressed on a following device to the screen riding.
//
//	@Id			CommandLiveRide
//	@Summary	Control the ride I am riding on another device
//	@Tags		Rides
//	@Security	Session
//	@Accept		json
//	@Param		command	body	LiveCommandInput	true	"easier, harder, pause, resume or end"
//	@Success	204
//	@Failure	400	"Unknown action"
//	@Failure	404	"Not riding"
//	@Router		/api/v1/rides/live/commands [post]
func (s *Store) CommandLiveRide(w http.ResponseWriter, r *http.Request) {
	var in LiveCommandInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&in); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	switch in.Action {
	case "easier", "harder", "pause", "resume", "end":
	default:
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	userID, _ := auth.UserID(r.Context())
	if !s.commandLive(userID, in.Action, time.Now()) {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// GetLiveRide answers the ride the rider is riding on another device.
//
//	@Id			GetLiveRide
//	@Summary	Get the ride I am riding on another device
//	@Tags		Rides
//	@Security	Session
//	@Produce	json
//	@Param		follow	query	bool	false	"True from a screen following the ride, so the riding one shares it often"
//	@Success	200	{object}	LiveRide
//	@Success	204	"Not riding"
//	@Router		/api/v1/rides/live [get]
func (s *Store) GetLiveRide(w http.ResponseWriter, r *http.Request) {
	userID, _ := auth.UserID(r.Context())
	v, ok := s.liveRide(userID, time.Now(), r.URL.Query().Get("follow") == "true")
	if !ok {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	writeJSON(w, v)
}
