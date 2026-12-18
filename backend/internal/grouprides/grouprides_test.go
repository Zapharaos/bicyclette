package grouprides

import (
	"context"
	"database/sql"
	"errors"
	"testing"
	"time"

	"github.com/Zapharaos/bicyclette/backend/internal/dbtest"
	"github.com/Zapharaos/bicyclette/backend/internal/friends"
	"github.com/Zapharaos/bicyclette/backend/internal/routes"
	"github.com/google/uuid"
)

func TestGroupRide(t *testing.T) {
	db := dbtest.Open(t)
	rts := routes.NewStore(db)
	s, ctx := NewStore(db, rts), context.Background()
	host, bob, eve := dbtest.User(t, db, "Host"), dbtest.User(t, db, "Bob"), dbtest.User(t, db, "Eve")
	db.MustExec(`INSERT INTO friendships (user_id, friend_id, accepted) VALUES ($1, $2, true)`, host, bob)
	route, err := rts.Create(ctx, host, "Loop", []routes.Point{{Lat: 45, Lon: 5}, {Lat: 45.01, Lon: 5, Dist: 1100}}, time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	// Eve is no friend of the host: she is left out of the invites.
	id, err := s.Create(ctx, host, CreateInput{RouteID: route.ID, FriendIDs: []uuid.UUID{bob, eve}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Create(ctx, bob, CreateInput{RouteID: route.ID, FriendIDs: []uuid.UUID{host}}); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("a group ride on someone else's route: %v", err)
	}
	if v, _ := s.Invites(ctx, bob); len(v) != 1 || v[0].HostName != "Host" {
		t.Fatalf("bob invites = %+v", v)
	}
	if p, _ := friends.NewStore(db).Pending(ctx, bob); p.GroupRides != 1 {
		t.Fatalf("bob pending = %+v", p)
	}
	if v, _ := s.Invites(ctx, eve); len(v) != 0 {
		t.Fatalf("eve invites = %+v", v)
	}
	if _, err := s.Join(ctx, eve, id); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("eve joins: %v", err)
	}
	if _, err := s.Position(ctx, bob, id, 0); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("bob posts before joining: %v", err)
	}

	j, err := s.Join(ctx, bob, id)
	if err != nil || j.RouteID == route.ID {
		t.Fatalf("bob joins on %v, %v: want his own copy", j.RouteID, err)
	}
	if v, _ := s.Invites(ctx, bob); len(v) != 1 || !v[0].Joined || v[0].Host {
		t.Fatalf("bob's joined ride, to rejoin: %+v", v)
	}
	if p, _ := friends.NewStore(db).Pending(ctx, bob); p.GroupRides != 0 {
		t.Fatalf("a joined ride still counts as pending: %+v", p)
	}
	if v, _ := s.Invites(ctx, host); len(v) != 1 || !v[0].Host || !v[0].Joined {
		t.Fatalf("host's own ride, to rejoin: %+v", v)
	}
	if hj, _ := s.Join(ctx, host, id); hj.RouteID != route.ID {
		t.Fatalf("host rides on %v", hj.RouteID)
	}

	if err := s.Start(ctx, bob, id); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("bob starts: %v", err)
	}
	if _, err := s.Position(ctx, host, id, 120); err != nil {
		t.Fatal(err)
	}
	if err := s.Start(ctx, host, id); err != nil {
		t.Fatal(err)
	}
	st, err := s.Position(ctx, bob, id, 80)
	if err != nil || st.Host || st.StartsInS == nil || *st.StartsInS < 5 || len(st.Riders) != 2 {
		t.Fatalf("state = %+v, %v", st, err)
	}
	for _, r := range st.Riders {
		if !r.Live || (r.ID == host && r.DistanceM != 120) || (r.ID == bob && r.DistanceM != 80) {
			t.Fatalf("rider = %+v", r)
		}
	}

	s.Forget(0)
	if len(s.live) != 0 {
		t.Fatal("positions kept after Forget")
	}
}
