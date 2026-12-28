package users_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/Zapharaos/bicyclette/backend/internal/dbtest"
	"github.com/Zapharaos/bicyclette/backend/internal/users"
	"github.com/google/uuid"
)

func TestUpdateProfile(t *testing.T) {
	db := dbtest.Open(t)
	store, ctx := users.NewPostgres(db), context.Background()
	ana, bob := dbtest.User(t, db, "Ana"), dbtest.User(t, db, "Bob")
	name := "ana-" + ana.String()[:8]

	u, err := store.UpdateProfile(ctx, ana, users.Profile{Username: name, FirstName: "Ana", LastName: "Belle", AvatarURL: "data:image/png;base64,x"})
	if err != nil || u.DisplayName != "Ana Belle" || *u.Username != name || u.AvatarURL != "data:image/png;base64,x" {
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

// What the periodic check of SSO sessions relies on.
func TestSSORecheck(t *testing.T) {
	db := dbtest.Open(t)
	store, ctx := users.NewPostgres(db), context.Background()
	id := users.Identity{Provider: "oidc", Subject: uuid.NewString(), RefreshToken: []byte("one")}
	u, err := store.Create(ctx, users.User{DisplayName: "Ana"}, id)
	if err != nil {
		t.Fatal(err)
	}
	due := func() (users.Identity, bool) {
		t.Helper()
		got, ok, err := store.DueForRecheck(ctx, u.ID, time.Minute)
		if err != nil {
			t.Fatal(err)
		}
		return got, ok
	}
	age := func() {
		db.MustExec(`UPDATE auth_identities SET checked_at = NOW() - INTERVAL '2 minutes' WHERE user_id = $1`, u.ID)
	}
	if _, ok := due(); ok {
		t.Fatal("due right after the sign-in")
	}
	age()
	got, ok := due()
	if !ok || got.Subject != id.Subject || got.UserID != u.ID || string(got.RefreshToken) != "one" {
		t.Fatalf("due = %+v %v", got, ok)
	}
	if _, ok := due(); ok {
		t.Fatal("two callers got the same check")
	}
	if err := store.ReplaceRefreshToken(ctx, got, []byte("two")); err != nil {
		t.Fatal(err)
	}

	revoked := func(iat time.Time, sso bool) bool {
		t.Helper()
		r, err := store.IsTokenRevoked(ctx, u.ID, uuid.New(), iat, sso)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	now := time.Now()
	// The first token was replaced: this check is out of date.
	if err := store.EndSSOSessions(ctx, got, now); err != nil || revoked(now.Add(-time.Hour), true) {
		t.Fatalf("an old check ended the sessions (%v)", err)
	}
	got.RefreshToken = []byte("two")
	if err := store.EndSSOSessions(ctx, got, now); err != nil {
		t.Fatal(err)
	}
	if !revoked(now.Add(-time.Hour), true) || revoked(now.Add(-time.Hour), false) || revoked(now.Add(time.Second), true) {
		t.Fatal("only the SSO sessions from before must end")
	}
	age()
	if _, ok := due(); ok {
		t.Fatal("still checked after the end")
	}
	// Signing in again stores a new token, and the checks go on.
	id.UserID, id.RefreshToken = u.ID, []byte("three")
	if err := store.RecordLogin(ctx, u, id); err != nil {
		t.Fatal(err)
	}
	age()
	if got, ok := due(); !ok || string(got.RefreshToken) != "three" {
		t.Fatalf("after a new sign-in: %+v %v", got, ok)
	}
}
