package users_test

import (
	"context"
	"errors"
	"testing"

	"github.com/Zapharaos/bicyclette/backend/internal/dbtest"
	"github.com/Zapharaos/bicyclette/backend/internal/users"
)

func TestUpdateProfile(t *testing.T) {
	db := dbtest.Open(t)
	store, ctx := users.NewPostgres(db), context.Background()
	ana, bob := dbtest.User(t, db, "Ana"), dbtest.User(t, db, "Bob")
	name := "ana-" + ana.String()[:8]

	u, err := store.UpdateProfile(ctx, ana, users.Profile{Username: name, FirstName: "Ana", LastName: "Belle", AvatarURL: "https://x/a.png"})
	if err != nil || u.DisplayName != "Ana Belle" || *u.Username != name || u.AvatarURL != "https://x/a.png" {
		t.Fatalf("update: %+v %v", u, err)
	}
	// An empty username keeps the current one; no names falls back to it.
	if u, err = store.UpdateProfile(ctx, ana, users.Profile{}); err != nil || *u.Username != name || u.DisplayName != "Ana Belle" || u.FirstName != "" {
		t.Fatalf("clear: %+v %v", u, err)
	}
	if _, err = store.UpdateProfile(ctx, bob, users.Profile{Username: name}); !errors.Is(err, users.ErrUsernameTaken) {
		t.Fatalf("taken: %v", err)
	}
}
