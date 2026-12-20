package routes

import (
	"context"
	"database/sql"
	"errors"
	"testing"
	"time"

	"github.com/Zapharaos/bicyclette/backend/internal/dbtest"
)

func TestRemoveRide(t *testing.T) {
	db := dbtest.Open(t)
	s, ctx := NewStore(db), context.Background()
	ann, bob := dbtest.User(t, db, "Ann"), dbtest.User(t, db, "Bob")
	route, err := s.Create(ctx, ann, "Col", []Point{{Lat: 45, Lon: 5}, {Lat: 45.01, Lon: 5, Dist: 1100}}, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	ride, err := s.createRide(ctx, ann, RideInput{RouteID: route.ID, StartedAt: time.Now(), DurationS: 60, DistanceM: 500})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.RemoveRide(ctx, bob, ride.ID); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("a stranger deletes the ride: %v", err)
	}
	if err := s.RemoveRide(ctx, ann, ride.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.RemoveRide(ctx, ann, ride.ID); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("deleted twice: %v", err)
	}
}
