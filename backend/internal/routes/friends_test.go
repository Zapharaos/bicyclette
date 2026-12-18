package routes

import (
	"context"
	"database/sql"
	"errors"
	"testing"
	"time"

	"github.com/Zapharaos/bicyclette/backend/internal/dbtest"
)

func TestFriendRoutes(t *testing.T) {
	db := dbtest.Open(t)
	s, ctx := NewStore(db), context.Background()
	ann, bob := dbtest.User(t, db, "Ann"), dbtest.User(t, db, "Bob")
	pts := []Point{{Lat: 45, Lon: 5, Dist: 0}, {Lat: 45.01, Lon: 5, Dist: 1100}}
	route, err := s.Create(ctx, ann, "Col", pts, time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	if _, err := s.Get(ctx, bob, route.ID); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("a stranger sees the route: %v", err)
	}
	if _, err := s.Copy(ctx, bob, route.ID); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("a stranger copies the route: %v", err)
	}

	db.MustExec(`INSERT INTO friendships (user_id, friend_id, accepted) VALUES ($1, $2, true)`, ann, bob)
	got, err := s.Get(ctx, bob, route.ID)
	if err != nil || got.Mine || len(got.Points) != 2 {
		t.Fatalf("friend get = %+v, %v", got, err)
	}
	if own, _ := s.Get(ctx, ann, route.ID); !own.Mine {
		t.Fatal("owner's route not mine")
	}

	c1, err := s.Copy(ctx, bob, route.ID)
	if err != nil || c1.ID == route.ID || c1.Name != "Col" {
		t.Fatalf("copy = %+v, %v", c1, err)
	}
	c2, err := s.Copy(ctx, bob, route.ID)
	if err != nil || c2.ID != c1.ID {
		t.Fatalf("second copy made another route: %v vs %v, %v", c2.ID, c1.ID, err)
	}
	in := RideInput{RouteID: route.ID, StartedAt: time.Now(), DurationS: 60, DistanceM: 500, Completed: true}
	if _, err := s.createRide(ctx, ann, in); err != nil {
		t.Fatal(err)
	}
	if v, err := s.FriendRides(ctx, bob); err != nil || len(v) != 1 || v[0].RiderName != "Ann" || v[0].DistanceM != 500 {
		t.Fatalf("friend rides = %+v, %v", v, err)
	}
	if v, _ := s.FriendRides(ctx, ann); len(v) != 0 {
		t.Fatalf("own rides in the friends feed: %+v", v)
	}
	var src string
	db.Get(&src, `SELECT source_route_id FROM routes WHERE id = $1`, c1.ID)
	if src != route.ID.String() {
		t.Fatalf("source = %s", src)
	}
}
