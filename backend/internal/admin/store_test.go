package admin

import (
	"context"
	"testing"

	"github.com/Zapharaos/bicyclette/backend/internal/dbtest"
	"github.com/google/uuid"
	"github.com/lib/pq"
)

func TestLosesRoles(t *testing.T) {
	db := dbtest.Open(t)
	s, ctx := NewStore(db), context.Background()
	give := func(role string) uuid.UUID {
		id := dbtest.User(t, db, "Ana")
		db.MustExec(`INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE name = $2`, id, role)
		t.Cleanup(func() { db.MustExec(`DELETE FROM users WHERE id = $1`, id) })
		return id
	}
	check := func(what string, id uuid.UUID, want bool) {
		t.Helper()
		if got, err := s.LosesRoles(ctx, id, []string{"superadmin"}); err != nil || got != want {
			t.Errorf("%s = %v %v, want %v", what, got, err, want)
		}
	}
	first, second := give("superadmin"), give("superadmin")
	check("a role nobody manages", give("admin"), false)
	check("one of several superadmins", first, true)

	var others []string
	if err := db.Select(&others, `UPDATE users u SET blocked = TRUE FROM user_roles ur JOIN roles r ON r.id = ur.role_id
		WHERE ur.user_id = u.id AND r.name = 'superadmin' AND NOT u.blocked AND u.id <> $1 RETURNING u.id`, first); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.MustExec(`UPDATE users SET blocked = FALSE WHERE id = ANY($1::uuid[])`, pq.Array(others)) })
	check("the last superadmin", first, false)
	check("a blocked one", second, true)
}
