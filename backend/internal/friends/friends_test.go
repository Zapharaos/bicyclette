package friends

import (
	"context"
	"database/sql"
	"errors"
	"testing"

	"github.com/Zapharaos/bicyclette/backend/internal/dbtest"
	"github.com/google/uuid"
)

func TestFriendFlow(t *testing.T) {
	db := dbtest.Open(t)
	s, ctx := NewStore(db), context.Background()
	ann, bob := dbtest.User(t, db, "Ann"), dbtest.User(t, db, "Bob")
	areFriends := func() bool {
		var v bool
		if err := db.Get(&v, `SELECT are_friends($1, $2)`, bob, ann); err != nil {
			t.Fatal(err)
		}
		return v
	}

	if err := s.Request(ctx, ann, ann); !errors.Is(err, ErrSelf) {
		t.Fatalf("self request: %v", err)
	}
	if err := s.Request(ctx, ann, uuid.New()); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("unknown rider: %v", err)
	}
	if err := s.Request(ctx, ann, bob); err != nil {
		t.Fatal(err)
	}
	if err := s.Request(ctx, ann, bob); err != nil { // asking twice is harmless
		t.Fatal(err)
	}
	if err := s.Accept(ctx, ann, bob); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("the asker cannot accept: %v", err)
	}
	if p, _ := s.Pending(ctx, bob); p.FriendRequests != 1 {
		t.Fatalf("bob pending = %+v", p)
	}
	if l, _ := s.List(ctx, bob); len(l) != 1 || l[0].Status != "incoming" || l[0].ID != ann {
		t.Fatalf("bob list = %+v", l)
	}
	if areFriends() {
		t.Fatal("friends before accepting")
	}
	// Bob asking back accepts Ann's request instead of making a second row.
	if err := s.Request(ctx, bob, ann); err != nil {
		t.Fatal(err)
	}
	if !areFriends() {
		t.Fatal("not friends after accepting")
	}
	if l, _ := s.List(ctx, ann); len(l) != 1 || l[0].Status != "friend" {
		t.Fatalf("ann list = %+v", l)
	}
	if err := s.Remove(ctx, bob, ann); err != nil {
		t.Fatal(err)
	}
	if areFriends() {
		t.Fatal("still friends after unfriending")
	}
	if err := s.Remove(ctx, bob, ann); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("second remove: %v", err)
	}
}
