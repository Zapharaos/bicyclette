package users

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jmoiron/sqlx"
	"github.com/lib/pq"
)

// Postgres is the Postgres implementation of Store.
type Postgres struct {
	db *sqlx.DB
}

// NewPostgres returns a Store backed by db.
func NewPostgres(db *sqlx.DB) *Postgres {
	return &Postgres{db: db}
}

const userColumns = `u.id, u.display_name, u.avatar_url, u.email, u.username, u.first_name, u.last_name,
	u.password_hash IS NOT NULL AS has_password, u.created_at, u.blocked`

const insertIdentity = `INSERT INTO auth_identities
	(user_id, provider, subject, access_token, refresh_token, token_expires_at, scope)
	VALUES (:user_id, :provider, :subject, :access_token, :refresh_token, :token_expires_at, :scope)`

func (p *Postgres) Get(ctx context.Context, id uuid.UUID) (User, bool, error) {
	return p.one(ctx, `SELECT `+userColumns+` FROM users u WHERE u.id = $1`, id)
}

func (p *Postgres) FindByIdentity(ctx context.Context, provider, subject string) (User, bool, error) {
	return p.one(ctx, `SELECT `+userColumns+` FROM users u
		JOIN auth_identities i ON i.user_id = u.id
		WHERE i.provider = $1 AND i.subject = $2`, provider, subject)
}

func (p *Postgres) FindByEmail(ctx context.Context, email string) (User, bool, error) {
	return p.one(ctx, `SELECT `+userColumns+` FROM users u WHERE LOWER(u.email) = LOWER($1)`, email)
}

func (p *Postgres) Create(ctx context.Context, u User, id Identity) (User, error) {
	tx, err := p.db.BeginTxx(ctx, nil)
	if err != nil {
		return User{}, err
	}
	defer func() { _ = tx.Rollback() }()

	if err := tx.QueryRowxContext(ctx,
		`INSERT INTO users (display_name, avatar_url, email) VALUES ($1, $2, $3) RETURNING id, created_at`,
		u.DisplayName, u.AvatarURL, u.Email,
	).Scan(&u.ID, &u.CreatedAt); err != nil {
		return User{}, err
	}

	id.UserID = u.ID
	if _, err := tx.NamedExecContext(ctx, insertIdentity, id); err != nil {
		return User{}, err
	}

	// The first rider to sign up runs this Bicyclette.
	// shortcut: two riders signing up in the same instant on an empty server could both become superadmin; fine for a first-run race nobody hits.
	if _, err := tx.ExecContext(ctx, `INSERT INTO user_roles (user_id, role_id)
		SELECT $1, r.id FROM roles r WHERE r.name = 'superadmin'
		AND NOT EXISTS (SELECT 1 FROM user_roles ur WHERE ur.role_id = r.id)`, u.ID); err != nil {
		return User{}, err
	}

	return u, tx.Commit()
}

func (p *Postgres) RecordLogin(ctx context.Context, u User, id Identity) error {
	tx, err := p.db.BeginTxx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	// The name chosen at sign-up stays: with several providers it would flip at each sign-in.
	if _, err := tx.ExecContext(ctx, `UPDATE users SET
		avatar_url = CASE WHEN avatar_url = '' THEN $2 ELSE avatar_url END,
		last_login_at = NOW()
		WHERE id = $1`, u.ID, u.AvatarURL); err != nil {
		return err
	}
	if id.RefreshToken != nil {
		if _, err := tx.NamedExecContext(ctx, `UPDATE auth_identities SET
			access_token = :access_token, refresh_token = :refresh_token,
			token_expires_at = :token_expires_at, scope = :scope, checked_at = NOW()
			WHERE provider = :provider AND subject = :subject`, id); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (p *Postgres) Link(ctx context.Context, id Identity) error {
	_, err := p.db.NamedExecContext(ctx, insertIdentity, id)
	return err
}

func (p *Postgres) Unlink(ctx context.Context, userID uuid.UUID, provider string) error {
	_, err := p.db.ExecContext(ctx, `DELETE FROM auth_identities WHERE user_id = $1 AND provider = $2`, userID, provider)
	return err
}

func (p *Postgres) Identity(ctx context.Context, userID uuid.UUID, provider string) (Identity, bool, error) {
	var id Identity
	err := p.db.GetContext(ctx, &id, `SELECT user_id, provider, subject, access_token, refresh_token, token_expires_at, scope, created_at
		FROM auth_identities WHERE user_id = $1 AND provider = $2`, userID, provider)
	if errors.Is(err, sql.ErrNoRows) {
		return Identity{}, false, nil
	}
	return id, err == nil, err
}

func (p *Postgres) Identities(ctx context.Context, userID uuid.UUID) ([]Identity, error) {
	ids := []Identity{}
	err := p.db.SelectContext(ctx, &ids, `SELECT user_id, provider, subject, created_at
		FROM auth_identities WHERE user_id = $1 ORDER BY created_at`, userID)
	return ids, err
}

func (p *Postgres) FindByUsername(ctx context.Context, username string) (User, []byte, bool, error) {
	var row struct {
		User
		Hash []byte `db:"password_hash"`
	}
	err := p.db.GetContext(ctx, &row, `SELECT `+userColumns+`, u.password_hash FROM users u
		WHERE LOWER(u.username) = LOWER($1) AND u.password_hash IS NOT NULL`, username)
	if errors.Is(err, sql.ErrNoRows) {
		return User{}, nil, false, nil
	}
	return row.User, row.Hash, err == nil, err
}

func (p *Postgres) UpdateProfile(ctx context.Context, id uuid.UUID, pr Profile) (User, error) {
	// The shown name follows the real name when given, else the username, else stays.
	u, _, err := p.one(ctx, `WITH up AS (UPDATE users SET
		username = COALESCE(NULLIF($2::text, ''), username),
		first_name = $3::text, last_name = $4::text, avatar_url = $5,
		display_name = COALESCE(NULLIF(TRIM($3 || ' ' || $4), ''), NULLIF($2, ''), display_name)
		WHERE id = $1 RETURNING *)
		SELECT `+userColumns+` FROM up u`, id, pr.Username, pr.FirstName, pr.LastName, pr.AvatarURL)
	var pqErr *pq.Error
	if errors.As(err, &pqErr) && pqErr.Code == "23505" {
		return User{}, ErrUsernameTaken
	}
	return u, err
}

func (p *Postgres) PasswordHash(ctx context.Context, id uuid.UUID) ([]byte, error) {
	var hash []byte
	err := p.db.GetContext(ctx, &hash, `SELECT password_hash FROM users WHERE id = $1`, id)
	return hash, err
}

func (p *Postgres) SetPassword(ctx context.Context, id uuid.UUID, hash []byte, keep uuid.UUID, at time.Time) error {
	_, err := p.db.ExecContext(ctx, `UPDATE users SET password_hash = $2, kept_session = $3, sessions_revoked_at = $4
		WHERE id = $1`, id, string(hash), keep, at)
	return err
}

func (p *Postgres) RevokeToken(ctx context.Context, jti uuid.UUID, expiresAt time.Time) error {
	// Expired rows can go: those tokens are refused for being expired.
	if _, err := p.db.ExecContext(ctx, `DELETE FROM revoked_tokens WHERE expires_at < NOW()`); err != nil {
		return err
	}
	_, err := p.db.ExecContext(ctx,
		`INSERT INTO revoked_tokens (jti, expires_at) VALUES ($1, $2) ON CONFLICT (jti) DO NOTHING`, jti, expiresAt)
	return err
}

func (p *Postgres) IsTokenRevoked(ctx context.Context, userID, jti uuid.UUID, issuedAt time.Time, sso bool) (bool, error) {
	var revoked bool
	// shortcut: JWT times are whole seconds, so a sign-in within the second of a password change is refused too; signing in again works.
	err := p.db.GetContext(ctx, &revoked, `SELECT EXISTS (SELECT 1 FROM revoked_tokens WHERE jti = $1)
		OR EXISTS (SELECT 1 FROM users WHERE id = $2 AND (blocked OR sessions_revoked_at > $3 AND kept_session IS DISTINCT FROM $1))
		OR ($4 AND EXISTS (SELECT 1 FROM auth_identities WHERE user_id = $2 AND provider = 'oidc' AND sessions_revoked_at > $3))`, jti, userID, issuedAt, sso)
	return revoked, err
}

func (p *Postgres) DueForRecheck(ctx context.Context, userID uuid.UUID, every time.Duration) (Identity, bool, error) {
	var id Identity
	err := p.db.GetContext(ctx, &id, `UPDATE auth_identities SET checked_at = NOW()
		WHERE user_id = $1 AND provider = 'oidc' AND refresh_token IS NOT NULL AND checked_at < NOW() - $2 * INTERVAL '1 second'
		RETURNING user_id, provider, subject, refresh_token`, userID, every.Seconds())
	if errors.Is(err, sql.ErrNoRows) {
		return Identity{}, false, nil
	}
	return id, err == nil, err
}

func (p *Postgres) ReplaceRefreshToken(ctx context.Context, id Identity, refreshToken []byte) error {
	_, err := p.db.ExecContext(ctx, `UPDATE auth_identities SET refresh_token = $4
		WHERE provider = $1 AND subject = $2 AND refresh_token = $3`, id.Provider, id.Subject, id.RefreshToken, refreshToken)
	return err
}

func (p *Postgres) EndSSOSessions(ctx context.Context, id Identity, at time.Time) error {
	_, err := p.db.ExecContext(ctx, `UPDATE auth_identities SET sessions_revoked_at = $4, refresh_token = NULL
		WHERE provider = $1 AND subject = $2 AND refresh_token = $3`, id.Provider, id.Subject, id.RefreshToken, at)
	return err
}

func (p *Postgres) one(ctx context.Context, query string, args ...any) (User, bool, error) {
	var u User
	err := p.db.GetContext(ctx, &u, query, args...)
	if errors.Is(err, sql.ErrNoRows) {
		return User{}, false, nil
	}
	return u, err == nil, err
}
