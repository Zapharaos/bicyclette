// Package friends links riders: a rider sends a request with the other's friend code, the other accepts.
// The friend code is the rider's id: unguessable, and it works for riders without a username.
package friends

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/Zapharaos/bicyclette/backend/internal/auth"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jmoiron/sqlx"
	"go.uber.org/zap"
)

// Friend is another rider, a friend or one side of a pending request.
type Friend struct {
	ID          uuid.UUID `db:"id" json:"id" validate:"required"`
	DisplayName string    `db:"display_name" json:"displayName" validate:"required"`
	AvatarURL   string    `db:"avatar_url" json:"avatarUrl" validate:"required"`
	// Status: friend, incoming (they asked you) or outgoing (you asked them).
	Status string `db:"status" json:"status" validate:"required" enums:"friend,incoming,outgoing"`
}

// Pending counts what waits for the rider's answer, for the nav badge.
type Pending struct {
	FriendRequests int `db:"friend_requests" json:"friendRequests" validate:"required"`
	GroupRides     int `db:"group_rides" json:"groupRides" validate:"required"`
}

// RequestInput is a friend request.
type RequestInput struct {
	// Code is the other rider's friend code.
	Code string `json:"code" validate:"required"`
}

type Store struct {
	db *sqlx.DB
}

func NewStore(db *sqlx.DB) *Store {
	return &Store{db: db}
}

// ErrSelf: a rider cannot befriend themself.
var ErrSelf = errors.New("friends: self")

func (s *Store) List(ctx context.Context, me uuid.UUID) ([]Friend, error) {
	v := []Friend{}
	err := s.db.SelectContext(ctx, &v, `SELECT u.id, u.display_name, u.avatar_url,
			CASE WHEN f.accepted THEN 'friend' WHEN f.user_id = $1 THEN 'outgoing' ELSE 'incoming' END AS status
		FROM friendships f
		JOIN users u ON u.id = CASE WHEN f.user_id = $1 THEN f.friend_id ELSE f.user_id END
		WHERE $1 IN (f.user_id, f.friend_id)
		ORDER BY f.accepted, u.display_name`, me)
	return v, err
}

// Request asks them to be friends; when they already asked, it accepts theirs.
// It answers sql.ErrNoRows when there is no such rider.
func (s *Store) Request(ctx context.Context, me, them uuid.UUID) error {
	if me == them {
		return ErrSelf
	}
	res, err := s.db.ExecContext(ctx, `UPDATE friendships SET accepted = true WHERE user_id = $2 AND friend_id = $1`, me, them)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n > 0 {
		return nil
	}
	var exists bool
	if err := s.db.GetContext(ctx, &exists, `SELECT EXISTS (SELECT 1 FROM users WHERE id = $1)`, them); err != nil {
		return err
	}
	if !exists {
		return sql.ErrNoRows
	}
	_, err = s.db.ExecContext(ctx, `INSERT INTO friendships (user_id, friend_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, me, them)
	return err
}

// Accept answers sql.ErrNoRows when they have not asked.
func (s *Store) Accept(ctx context.Context, me, them uuid.UUID) error {
	return one(s.db.ExecContext(ctx, `UPDATE friendships SET accepted = true WHERE user_id = $2 AND friend_id = $1 AND NOT accepted`, me, them))
}

// Remove unfriends, declines or cancels; sql.ErrNoRows when there is nothing between them.
func (s *Store) Remove(ctx context.Context, me, them uuid.UUID) error {
	return one(s.db.ExecContext(ctx, `DELETE FROM friendships WHERE (user_id = $1 AND friend_id = $2) OR (user_id = $2 AND friend_id = $1)`, me, them))
}

func (s *Store) Pending(ctx context.Context, me uuid.UUID) (Pending, error) {
	var v Pending
	err := s.db.GetContext(ctx, &v, `SELECT
		(SELECT count(*) FROM friendships WHERE friend_id = $1 AND NOT accepted) AS friend_requests,
		(SELECT count(*) FROM group_ride_riders gr JOIN group_rides g ON g.id = gr.group_ride_id
			WHERE gr.user_id = $1 AND NOT gr.joined AND g.created_at > NOW() - INTERVAL '12 hours') AS group_rides`, me)
	return v, err
}

func one(res sql.Result, err error) error {
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return sql.ErrNoRows
	}
	return nil
}

// ListFriends answers the rider's friends and pending requests, requests first.
//
//	@Id			ListFriends
//	@Summary	List my friends and requests
//	@Tags		Friends
//	@Security	Session
//	@Produce	json
//	@Success	200	{array}	Friend
//	@Router		/api/v1/friends [get]
func (s *Store) ListFriends(w http.ResponseWriter, r *http.Request) {
	me, _ := auth.UserID(r.Context())
	v, err := s.List(r.Context(), me)
	if err != nil {
		zap.L().Error("friends.List", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	writeJSON(w, v)
}

// RequestFriend sends a friend request, or accepts theirs if they already asked.
//
//	@Id			RequestFriend
//	@Summary	Send a friend request
//	@Tags		Friends
//	@Security	Session
//	@Accept		json
//	@Param		request	body	RequestInput	true	"Their friend code"
//	@Success	204
//	@Failure	400	"That is your own code"
//	@Failure	404	"No such rider"
//	@Router		/api/v1/friends [post]
func (s *Store) RequestFriend(w http.ResponseWriter, r *http.Request) {
	var in RequestInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&in); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	them, err := uuid.Parse(in.Code)
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	me, _ := auth.UserID(r.Context())
	status(w, "friends.Request", s.Request(r.Context(), me, them))
}

// AcceptFriend accepts their request.
//
//	@Id			AcceptFriend
//	@Summary	Accept a friend request
//	@Tags		Friends
//	@Security	Session
//	@Param		id	path	string	true	"Rider id"
//	@Success	204
//	@Failure	404	"No such request"
//	@Router		/api/v1/friends/{id}/accept [post]
func (s *Store) AcceptFriend(w http.ResponseWriter, r *http.Request) {
	s.withThem(w, r, "friends.Accept", s.Accept)
}

// RemoveFriend unfriends, declines their request or cancels yours.
//
//	@Id			RemoveFriend
//	@Summary	Unfriend, decline or cancel
//	@Tags		Friends
//	@Security	Session
//	@Param		id	path	string	true	"Rider id"
//	@Success	204
//	@Failure	404	"Nothing between you"
//	@Router		/api/v1/friends/{id} [delete]
func (s *Store) RemoveFriend(w http.ResponseWriter, r *http.Request) {
	s.withThem(w, r, "friends.Remove", s.Remove)
}

// GetPending counts what waits for the rider's answer.
//
//	@Id			GetPending
//	@Summary	Count pending friend requests and group-ride invites
//	@Tags		Friends
//	@Security	Session
//	@Produce	json
//	@Success	200	{object}	Pending
//	@Router		/api/v1/user/pending [get]
func (s *Store) GetPending(w http.ResponseWriter, r *http.Request) {
	me, _ := auth.UserID(r.Context())
	v, err := s.Pending(r.Context(), me)
	if err != nil {
		zap.L().Error("friends.Pending", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	writeJSON(w, v)
}

func (s *Store) withThem(w http.ResponseWriter, r *http.Request, op string, f func(context.Context, uuid.UUID, uuid.UUID) error) {
	them, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	me, _ := auth.UserID(r.Context())
	status(w, op, f(r.Context(), me, them))
}

func status(w http.ResponseWriter, op string, err error) {
	switch {
	case errors.Is(err, ErrSelf):
		w.WriteHeader(http.StatusBadRequest)
	case errors.Is(err, sql.ErrNoRows):
		w.WriteHeader(http.StatusNotFound)
	case err != nil:
		zap.L().Error(op, zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}
