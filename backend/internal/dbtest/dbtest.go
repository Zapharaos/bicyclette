// Package dbtest opens a migrated Postgres for tests that need real SQL.
package dbtest

import (
	"os"
	"testing"

	"github.com/Zapharaos/bicyclette/backend/migrations"
	"github.com/google/uuid"
	"github.com/jmoiron/sqlx"
	_ "github.com/lib/pq"
)

// Open skips the test unless BICYCLETTE_TEST_DSN names a throwaway database,
// e.g. "postgres://postgres:postgres@localhost:5432/bicyclette_test?sslmode=disable".
func Open(t *testing.T) *sqlx.DB {
	t.Helper()
	dsn := os.Getenv("BICYCLETTE_TEST_DSN")
	if dsn == "" {
		t.Skip("BICYCLETTE_TEST_DSN not set")
	}
	db, err := sqlx.Open("postgres", dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := migrations.Migrate(db.DB); err != nil {
		t.Fatal(err)
	}
	return db
}

// User creates a rider and answers its id.
func User(t *testing.T, db *sqlx.DB, name string) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	if err := db.Get(&id, `INSERT INTO users (display_name) VALUES ($1) RETURNING id`, name); err != nil {
		t.Fatal(err)
	}
	return id
}
