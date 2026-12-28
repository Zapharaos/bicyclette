// Package admin runs the admin panel: roles, the permissions they grant, the riders
// holding them, and instance settings, modelled on fihub.
package admin

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"time"

	"github.com/Zapharaos/bicyclette/backend/internal/auth"
	"github.com/google/uuid"
	"github.com/jmoiron/sqlx"
	"github.com/lib/pq"
)

// SuperadminRole holds "*" and cannot be changed or deleted.
const SuperadminRole = "superadmin"

// ErrLastSuperadmin refuses a change that would leave nobody able to run the instance.
var ErrLastSuperadmin = auth.ErrLastSuperadmin

// Permission is one thing a role can allow.
type Permission struct {
	ID          uuid.UUID `db:"id" json:"id" validate:"required"`
	Value       string    `db:"value" json:"value" validate:"required"`
	Description string    `db:"description" json:"description" validate:"required"`
}

// Role is a named set of permissions.
type Role struct {
	ID          uuid.UUID      `db:"id" json:"id" validate:"required"`
	Name        string         `db:"name" json:"name" validate:"required"`
	Permissions pq.StringArray `db:"permissions" json:"permissions" validate:"required"`
}

// Rider is an account as the admin panel lists it.
type Rider struct {
	ID          uuid.UUID      `db:"id" json:"id" validate:"required"`
	DisplayName string         `db:"display_name" json:"displayName" validate:"required"`
	Email       *string        `db:"email" json:"email"`
	CreatedAt   time.Time      `db:"created_at" json:"createdAt" validate:"required"`
	Providers   pq.StringArray `db:"providers" json:"providers" validate:"required"`
	Roles       pq.StringArray `db:"roles" json:"roles" validate:"required"`
	// Blocked: the rider can no longer sign in.
	Blocked bool `db:"blocked" json:"blocked" validate:"required"`
}

// Store reads and writes roles, permissions and settings in Postgres.
type Store struct {
	db *sqlx.DB
}

func NewStore(db *sqlx.DB) *Store {
	return &Store{db: db}
}

// UserPermissions returns the permission values the user's roles grant.
func (s *Store) UserPermissions(ctx context.Context, userID uuid.UUID) ([]string, error) {
	perms := []string{}
	err := s.db.SelectContext(ctx, &perms, `SELECT DISTINCT p.value FROM user_roles ur
		JOIN role_permissions rp ON rp.role_id = ur.role_id
		JOIN permissions p ON p.id = rp.permission_id
		WHERE ur.user_id = $1 ORDER BY p.value`, userID)
	return perms, err
}

func (s *Store) Permissions(ctx context.Context) ([]Permission, error) {
	perms := []Permission{}
	err := s.db.SelectContext(ctx, &perms, `SELECT id, value, description FROM permissions ORDER BY value`)
	return perms, err
}

func (s *Store) Roles(ctx context.Context) ([]Role, error) {
	roles := []Role{}
	err := s.db.SelectContext(ctx, &roles, `SELECT r.id, r.name,
		COALESCE(ARRAY_AGG(p.value ORDER BY p.value) FILTER (WHERE p.value IS NOT NULL), '{}') AS permissions
		FROM roles r
		LEFT JOIN role_permissions rp ON rp.role_id = r.id
		LEFT JOIN permissions p ON p.id = rp.permission_id
		GROUP BY r.id ORDER BY r.name = 'superadmin' DESC, r.name`)
	return roles, err
}

func (s *Store) Riders(ctx context.Context) ([]Rider, error) {
	riders := []Rider{}
	// shortcut: the first 5000 only, no paging; add a search if an instance grows past that.
	err := s.db.SelectContext(ctx, &riders, `SELECT u.id, u.display_name, u.email, u.created_at, u.blocked,
		COALESCE((SELECT ARRAY_AGG(i.provider ORDER BY i.provider) FROM auth_identities i WHERE i.user_id = u.id), '{}')
			|| CASE WHEN u.password_hash IS NOT NULL THEN '{password}'::text[] ELSE '{}' END AS providers,
		COALESCE((SELECT ARRAY_AGG(r.name ORDER BY r.name) FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id), '{}') AS roles
		FROM users u ORDER BY u.created_at LIMIT 5000`)
	return riders, err
}

// UserRoles returns the names of the user's roles.
func (s *Store) UserRoles(ctx context.Context, userID uuid.UUID) ([]string, error) {
	names := []string{}
	err := s.db.SelectContext(ctx, &names, `SELECT r.name FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1`, userID)
	return names, err
}

// SaveRole creates (id nil) or updates a role and its permissions. The superadmin role is read-only.
func (s *Store) SaveRole(ctx context.Context, id uuid.UUID, name string, permissions []string) (uuid.UUID, error) {
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return uuid.Nil, err
	}
	defer func() { _ = tx.Rollback() }()

	if id == uuid.Nil {
		err = tx.GetContext(ctx, &id, `INSERT INTO roles (name) VALUES ($1) RETURNING id`, name)
	} else {
		var res sql.Result
		res, err = tx.ExecContext(ctx, `UPDATE roles SET name = $2 WHERE id = $1 AND name <> 'superadmin'`, id, name)
		if n, _ := rowsAffected(res, err); err == nil && n == 0 {
			return uuid.Nil, sql.ErrNoRows
		}
	}
	if err != nil {
		return uuid.Nil, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM role_permissions WHERE role_id = $1`, id); err != nil {
		return uuid.Nil, err
	}
	// "*" stays the superadmin's: no other role can be made all-powerful.
	if _, err := tx.ExecContext(ctx, `INSERT INTO role_permissions (role_id, permission_id)
		SELECT $1, id FROM permissions WHERE value = ANY($2) AND value <> '*'`, id, pq.Array(permissions)); err != nil {
		return uuid.Nil, err
	}
	return id, tx.Commit()
}

func (s *Store) DeleteRole(ctx context.Context, id uuid.UUID) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM roles WHERE id = $1 AND name <> 'superadmin'`, id)
	if n, _ := rowsAffected(res, err); err == nil && n == 0 {
		return sql.ErrNoRows
	}
	return err
}

// SetUserRoles replaces the rider's roles (by name), keeping at least one superadmin.
func (s *Store) SetUserRoles(ctx context.Context, userID uuid.UUID, roles []string) error {
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	// Serialize role changes so two admins cannot each remove the other's superadmin.
	if _, err := tx.ExecContext(ctx, `LOCK TABLE user_roles IN SHARE ROW EXCLUSIVE MODE`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM user_roles WHERE user_id = $1`, userID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO user_roles (user_id, role_id)
		SELECT $1, id FROM roles WHERE name = ANY($2)`, userID, pq.Array(roles)); err != nil {
		return err
	}
	left, err := superadmins(ctx, tx)
	if err != nil {
		return err
	}
	if left == 0 && !slices.Contains(roles, SuperadminRole) {
		return ErrLastSuperadmin
	}
	return tx.Commit()
}

// superadmins counts the riders who can still run the instance: a blocked one cannot.
func superadmins(ctx context.Context, tx *sqlx.Tx) (int, error) {
	var n int
	err := tx.GetContext(ctx, &n, `SELECT COUNT(*) FROM user_roles ur JOIN roles r ON r.id = ur.role_id
		JOIN users u ON u.id = ur.user_id WHERE r.name = 'superadmin' AND NOT u.blocked`)
	return n, err
}

// SetBlocked shuts a rider out, or lets them back in, keeping at least one superadmin.
// It answers sql.ErrNoRows when there is no such rider.
func (s *Store) SetBlocked(ctx context.Context, userID uuid.UUID, blocked bool) error {
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, `LOCK TABLE user_roles IN SHARE ROW EXCLUSIVE MODE`); err != nil {
		return err
	}
	// Blocking also revokes the open sessions for good: unblocking must not bring them back.
	res, err := tx.ExecContext(ctx, `UPDATE users SET blocked = $2::boolean,
		sessions_revoked_at = CASE WHEN $2::boolean THEN $3 ELSE sessions_revoked_at END,
		kept_session = CASE WHEN $2::boolean THEN NULL ELSE kept_session END
		WHERE id = $1`, userID, blocked, time.Now())
	if n, err := rowsAffected(res, err); err != nil {
		return err
	} else if n == 0 {
		return sql.ErrNoRows
	}
	left, err := superadmins(ctx, tx)
	if err != nil {
		return err
	}
	if blocked && left == 0 {
		return ErrLastSuperadmin
	}
	return tx.Commit()
}

// SyncRoles gives the user exactly the granted roles among the managed ones (SSO role
// mapping), keeping at least one superadmin. Unknown role names are ignored.
func (s *Store) SyncRoles(ctx context.Context, userID uuid.UUID, managed, granted []string) error {
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, `LOCK TABLE user_roles IN SHARE ROW EXCLUSIVE MODE`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM user_roles WHERE user_id = $1
		AND role_id IN (SELECT id FROM roles WHERE name = ANY($2) AND NOT name = ANY($3))`,
		userID, pq.Array(managed), pq.Array(granted)); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO user_roles (user_id, role_id)
		SELECT $1, id FROM roles WHERE name = ANY($2) ON CONFLICT DO NOTHING`, userID, pq.Array(granted)); err != nil {
		return err
	}
	left, err := superadmins(ctx, tx)
	if err != nil {
		return err
	}
	if left == 0 {
		return ErrLastSuperadmin
	}
	return tx.Commit()
}

// LosesRoles reports whether the user has one of the managed roles, and is not the last superadmin.
func (s *Store) LosesRoles(ctx context.Context, userID uuid.UUID, managed []string) (bool, error) {
	var loses bool
	err := s.db.GetContext(ctx, &loses, `WITH su AS (
			SELECT ur.user_id FROM user_roles ur JOIN roles r ON r.id = ur.role_id JOIN users u ON u.id = ur.user_id
			WHERE r.name = 'superadmin' AND NOT u.blocked)
		SELECT EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1 AND r.name = ANY($2))
			AND NOT (EXISTS (SELECT 1 FROM su WHERE user_id = $1) AND NOT EXISTS (SELECT 1 FROM su WHERE user_id <> $1))`,
		userID, pq.Array(managed))
	return loses, err
}

// Setting returns the JSON value stored under key.
func (s *Store) Setting(ctx context.Context, key string) (string, bool, error) {
	var v string
	err := s.db.GetContext(ctx, &v, `SELECT value FROM app_settings WHERE key = $1`, key)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	return v, err == nil, err
}

func (s *Store) SetSetting(ctx context.Context, key, value string) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO app_settings (key, value) VALUES ($1, $2)
		ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, key, value)
	return err
}

func rowsAffected(res sql.Result, err error) (int64, error) {
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}
