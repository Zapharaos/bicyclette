// Package grouprides lets friends ride the host's route at the same time and see each other on it.
//
// Each rider's screen posts its distance once a second and gets everyone's back in the answer:
// one request does both ways, needs no streaming connection, and carries the usual session cookie.
package grouprides

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"sync"
	"time"

	"github.com/Zapharaos/bicyclette/backend/internal/auth"
	"github.com/Zapharaos/bicyclette/backend/internal/routes"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jmoiron/sqlx"
	"go.uber.org/zap"
)

// countdown between the host pressing Start and everyone's ride starting.
const countdown = 10 * time.Second

// staleAfter: a rider whose screen has not posted for this long has dropped out.
const staleAfter = 15 * time.Second

// Store keeps group rides in Postgres and live positions in memory.
// shortcut: positions live in this process only; move them to Redis or Postgres LISTEN/NOTIFY if the backend ever runs more than one replica.
type Store struct {
	db     *sqlx.DB
	routes *routes.Store
	mu     sync.Mutex
	live   map[uuid.UUID]map[uuid.UUID]position
}

type position struct {
	distanceM float64
	at        time.Time
}

func NewStore(db *sqlx.DB, rts *routes.Store) *Store {
	s := &Store{db: db, routes: rts, live: map[uuid.UUID]map[uuid.UUID]position{}}
	go func() {
		for range time.Tick(time.Minute) {
			s.Forget(10 * time.Minute)
		}
	}()
	return s
}

// CreateInput is a new group ride on one of the host's routes.
type CreateInput struct {
	RouteID   uuid.UUID   `json:"routeId" validate:"required"`
	FriendIDs []uuid.UUID `json:"friendIds" validate:"required"`
}

// Invite is a group ride the rider is asked to, joined, or hosts; the last two can be rejoined.
type Invite struct {
	ID             uuid.UUID `db:"id" json:"id" validate:"required"`
	HostName       string    `db:"host_name" json:"hostName" validate:"required"`
	HostAvatarURL  string    `db:"host_avatar_url" json:"hostAvatarUrl" validate:"required"`
	RouteName      string    `db:"route_name" json:"routeName" validate:"required"`
	RouteDistanceM float64   `db:"route_distance_m" json:"routeDistanceM" validate:"required"`
	CreatedAt      time.Time `db:"created_at" json:"createdAt" validate:"required"`
	// Joined: the rider is in it already (host included), so it reopens instead of asking.
	Joined bool `db:"joined" json:"joined" validate:"required"`
	Host   bool `db:"host" json:"host" validate:"required"`
}

// Joined answers the route the rider rides it on: the host's, or the rider's own copy of it.
type Joined struct {
	ID      uuid.UUID `json:"id" validate:"required"`
	RouteID uuid.UUID `json:"routeId" validate:"required"`
}

// Rider is one rider of a group ride as the ride screen shows them.
type Rider struct {
	ID          uuid.UUID `db:"id" json:"id" validate:"required"`
	DisplayName string    `db:"display_name" json:"displayName" validate:"required"`
	// Live is true while their screen posts; DistanceM is their last known distance.
	Live      bool    `json:"live" validate:"required"`
	DistanceM float64 `json:"distanceM" validate:"required"`
}

// State is a group ride right now.
type State struct {
	Host bool `json:"host" validate:"required"`
	// StartsInS counts down to the shared start (negative once started); absent until the host starts.
	StartsInS *float64 `json:"startsInS,omitempty"`
	Riders    []Rider  `json:"riders" validate:"required"`
}

// PositionInput is where the rider is now.
type PositionInput struct {
	DistanceM float64 `json:"distanceM" validate:"required"`
}

// Invites lasts this long: a group ride is for now, not for next week.
const recent = `g.created_at > NOW() - INTERVAL '12 hours'`

func (s *Store) Create(ctx context.Context, host uuid.UUID, in CreateInput) (uuid.UUID, error) {
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return uuid.Nil, err
	}
	defer func() { _ = tx.Rollback() }()
	var id uuid.UUID
	if err := tx.GetContext(ctx, &id, `INSERT INTO group_rides (host_id, route_id) SELECT $1, id FROM routes WHERE id = $2 AND user_id = $1 RETURNING id`, host, in.RouteID); err != nil {
		return uuid.Nil, err
	}
	// Only friends are invited; anyone else in the list is left out.
	if _, err := tx.ExecContext(ctx, `INSERT INTO group_ride_riders (group_ride_id, user_id)
		SELECT $1, f FROM unnest($3::uuid[]) f WHERE are_friends(f, $2) ON CONFLICT DO NOTHING`, id, host, uuidArray(in.FriendIDs)); err != nil {
		return uuid.Nil, err
	}
	return id, tx.Commit()
}

func (s *Store) Invites(ctx context.Context, me uuid.UUID) ([]Invite, error) {
	v := []Invite{}
	err := s.db.SelectContext(ctx, &v, `SELECT g.id, u.display_name AS host_name, u.avatar_url AS host_avatar_url,
			r.name AS route_name, r.distance_m AS route_distance_m, g.created_at,
			g.host_id = $1 OR COALESCE(gr.joined, false) AS joined, g.host_id = $1 AS host
		FROM group_rides g
		JOIN users u ON u.id = g.host_id
		JOIN routes r ON r.id = g.route_id
		LEFT JOIN group_ride_riders gr ON gr.group_ride_id = g.id AND gr.user_id = $1
		WHERE (g.host_id = $1 OR gr.user_id = $1) AND `+recent+` ORDER BY g.created_at DESC`, me)
	return v, err
}

// Join answers sql.ErrNoRows unless the rider is the host or invited.
func (s *Store) Join(ctx context.Context, me, id uuid.UUID) (Joined, error) {
	var g struct {
		HostID  uuid.UUID `db:"host_id"`
		RouteID uuid.UUID `db:"route_id"`
	}
	err := s.db.GetContext(ctx, &g, `SELECT g.host_id, g.route_id FROM group_rides g
		WHERE g.id = $2 AND `+recent+` AND (g.host_id = $1 OR EXISTS (SELECT 1 FROM group_ride_riders WHERE group_ride_id = g.id AND user_id = $1))`, me, id)
	if err != nil {
		return Joined{}, err
	}
	if g.HostID == me {
		return Joined{ID: id, RouteID: g.RouteID}, nil
	}
	copied, err := s.routes.Copy(ctx, me, g.RouteID)
	if err != nil {
		return Joined{}, err
	}
	_, err = s.db.ExecContext(ctx, `UPDATE group_ride_riders SET joined = true WHERE group_ride_id = $1 AND user_id = $2`, id, me)
	return Joined{ID: id, RouteID: copied.ID}, err
}

// Decline answers sql.ErrNoRows when the rider was not invited.
func (s *Store) Decline(ctx context.Context, me, id uuid.UUID) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM group_ride_riders WHERE group_ride_id = $1 AND user_id = $2`, id, me)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return sql.ErrNoRows
	}
	return nil
}

// Start sets the shared start, once; sql.ErrNoRows unless the rider hosts it.
func (s *Store) Start(ctx context.Context, me, id uuid.UUID) error {
	var ok bool
	err := s.db.GetContext(ctx, &ok, `UPDATE group_rides SET start_at = COALESCE(start_at, NOW() + $3 * INTERVAL '1 second')
		WHERE id = $2 AND host_id = $1 RETURNING true`, me, id, countdown.Seconds())
	return err
}

// Position records where the rider is and answers everyone's; sql.ErrNoRows unless they host it or joined.
func (s *Store) Position(ctx context.Context, me, id uuid.UUID, distanceM float64) (State, error) {
	var g struct {
		HostID  uuid.UUID  `db:"host_id"`
		StartAt *time.Time `db:"start_at"`
	}
	if err := s.db.GetContext(ctx, &g, `SELECT host_id, start_at FROM group_rides g WHERE id = $2 AND `+recent+`
		AND (host_id = $1 OR EXISTS (SELECT 1 FROM group_ride_riders WHERE group_ride_id = g.id AND user_id = $1 AND joined))`, me, id); err != nil {
		return State{}, err
	}
	riders := []Rider{}
	if err := s.db.SelectContext(ctx, &riders, `SELECT u.id, u.display_name FROM users u WHERE u.id = $1
		UNION ALL SELECT u.id, u.display_name FROM group_ride_riders gr JOIN users u ON u.id = gr.user_id WHERE gr.group_ride_id = $2 AND gr.joined`, g.HostID, id); err != nil {
		return State{}, err
	}
	now := time.Now()
	s.mu.Lock()
	ride := s.live[id]
	if ride == nil {
		ride = map[uuid.UUID]position{}
		s.live[id] = ride
	}
	ride[me] = position{distanceM: distanceM, at: now}
	for i := range riders {
		if p, ok := ride[riders[i].ID]; ok {
			riders[i].DistanceM, riders[i].Live = p.distanceM, now.Sub(p.at) < staleAfter
		}
	}
	s.mu.Unlock()
	st := State{Host: g.HostID == me, Riders: riders}
	if g.StartAt != nil {
		in := g.StartAt.Sub(now).Seconds()
		st.StartsInS = &in
	}
	return st, nil
}

// Forget drops live positions of rides nobody posted to for a while, so memory stays flat.
func (s *Store) Forget(olderThan time.Duration) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, ride := range s.live {
		alive := false
		for _, p := range ride {
			alive = alive || time.Since(p.at) < olderThan
		}
		if !alive {
			delete(s.live, id)
		}
	}
}

// uuidArray formats ids as a Postgres array literal.
func uuidArray(ids []uuid.UUID) string {
	b := []byte{'{'}
	for i, id := range ids {
		if i > 0 {
			b = append(b, ',')
		}
		b = append(b, id.String()...)
	}
	return string(append(b, '}'))
}

// CreateGroupRide starts a group ride on one of the host's routes and invites friends to it.
//
//	@Id			CreateGroupRide
//	@Summary	Create a group ride
//	@Tags		GroupRides
//	@Security	Session
//	@Accept		json
//	@Produce	json
//	@Param		groupRide	body	CreateInput	true	"Route and friends"
//	@Success	200	{object}	Joined
//	@Failure	400	"Invalid input"
//	@Failure	404	"No such route"
//	@Router		/api/v1/group-rides [post]
func (s *Store) CreateGroupRide(w http.ResponseWriter, r *http.Request) {
	var in CreateInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<14)).Decode(&in); err != nil || len(in.FriendIDs) == 0 || len(in.FriendIDs) > 50 {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	me, _ := auth.UserID(r.Context())
	id, err := s.Create(r.Context(), me, in)
	if fail(w, "grouprides.Create", err) {
		return
	}
	writeJSON(w, Joined{ID: id, RouteID: in.RouteID})
}

// ListInvites answers the rider's group rides of the last 12 hours: invites, and the ones they are in, to rejoin.
//
//	@Id			ListInvites
//	@Summary	List my group rides and invites
//	@Tags		GroupRides
//	@Security	Session
//	@Produce	json
//	@Success	200	{array}	Invite
//	@Router		/api/v1/group-rides/invites [get]
func (s *Store) ListInvites(w http.ResponseWriter, r *http.Request) {
	me, _ := auth.UserID(r.Context())
	v, err := s.Invites(r.Context(), me)
	if fail(w, "grouprides.Invites", err) {
		return
	}
	writeJSON(w, v)
}

// JoinGroupRide joins a group ride, copying the host's route for the rider if needed.
//
//	@Id			JoinGroupRide
//	@Summary	Join a group ride
//	@Tags		GroupRides
//	@Security	Session
//	@Produce	json
//	@Param		id	path	string	true	"Group ride id"
//	@Success	200	{object}	Joined
//	@Failure	404	"No such group ride for you"
//	@Router		/api/v1/group-rides/{id}/join [post]
func (s *Store) JoinGroupRide(w http.ResponseWriter, r *http.Request) {
	withID(w, r, func(me, id uuid.UUID) {
		v, err := s.Join(r.Context(), me, id)
		if !fail(w, "grouprides.Join", err) {
			writeJSON(w, v)
		}
	})
}

// DeclineGroupRide turns an invite down.
//
//	@Id			DeclineGroupRide
//	@Summary	Decline a group-ride invite
//	@Tags		GroupRides
//	@Security	Session
//	@Param		id	path	string	true	"Group ride id"
//	@Success	204
//	@Failure	404	"No such invite"
//	@Router		/api/v1/group-rides/{id}/decline [post]
func (s *Store) DeclineGroupRide(w http.ResponseWriter, r *http.Request) {
	withID(w, r, func(me, id uuid.UUID) {
		if !fail(w, "grouprides.Decline", s.Decline(r.Context(), me, id)) {
			w.WriteHeader(http.StatusNoContent)
		}
	})
}

// StartGroupRide sets the shared start a few seconds ahead; only the host can.
//
//	@Id			StartGroupRide
//	@Summary	Start a group ride
//	@Tags		GroupRides
//	@Security	Session
//	@Param		id	path	string	true	"Group ride id"
//	@Success	204
//	@Failure	404	"No such group ride you host"
//	@Router		/api/v1/group-rides/{id}/start [post]
func (s *Store) StartGroupRide(w http.ResponseWriter, r *http.Request) {
	withID(w, r, func(me, id uuid.UUID) {
		if !fail(w, "grouprides.Start", s.Start(r.Context(), me, id)) {
			w.WriteHeader(http.StatusNoContent)
		}
	})
}

// PostPosition records where the rider is and answers where everyone is; the ride screen calls it every second.
//
//	@Id			PostPosition
//	@Summary	Share my position, get everyone's
//	@Tags		GroupRides
//	@Security	Session
//	@Accept		json
//	@Produce	json
//	@Param		id			path	string			true	"Group ride id"
//	@Param		position	body	PositionInput	true	"Where I am"
//	@Success	200	{object}	State
//	@Failure	400	"Invalid position"
//	@Failure	404	"Not in this group ride"
//	@Router		/api/v1/group-rides/{id}/position [post]
func (s *Store) PostPosition(w http.ResponseWriter, r *http.Request) {
	var in PositionInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&in); err != nil || in.DistanceM < 0 || in.DistanceM > 1e7 || math.IsNaN(in.DistanceM) {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	withID(w, r, func(me, id uuid.UUID) {
		v, err := s.Position(r.Context(), me, id, in.DistanceM)
		if !fail(w, "grouprides.Position", err) {
			writeJSON(w, v)
		}
	})
}

func withID(w http.ResponseWriter, r *http.Request, f func(me, id uuid.UUID)) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	me, _ := auth.UserID(r.Context())
	f(me, id)
}

// fail writes the error's status and answers true when there was one.
func fail(w http.ResponseWriter, op string, err error) bool {
	switch {
	case err == nil:
		return false
	case errors.Is(err, sql.ErrNoRows):
		w.WriteHeader(http.StatusNotFound)
	default:
		zap.L().Error(op, zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
	}
	return true
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}
