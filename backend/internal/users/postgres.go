package users

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jmoiron/sqlx"
)

// Postgres is the Postgres implementation of Store.
type Postgres struct {
	db *sqlx.DB
}

// NewPostgres returns a Store backed by db.
func NewPostgres(db *sqlx.DB) *Postgres {
	return &Postgres{db: db}
}

const userColumns = `u.id, u.display_name, u.avatar_url, u.created_at`

func (p *Postgres) Get(ctx context.Context, id uuid.UUID) (User, bool, error) {
	return p.one(ctx, `SELECT `+userColumns+` FROM users u WHERE u.id = $1`, id)
}

func (p *Postgres) FindByIdentity(ctx context.Context, provider, subject string) (User, bool, error) {
	return p.one(ctx, `SELECT `+userColumns+` FROM users u
		JOIN auth_identities i ON i.user_id = u.id
		WHERE i.provider = $1 AND i.subject = $2`, provider, subject)
}

func (p *Postgres) Create(ctx context.Context, u User, id Identity) (User, error) {
	tx, err := p.db.BeginTxx(ctx, nil)
	if err != nil {
		return User{}, err
	}
	defer func() { _ = tx.Rollback() }()

	if err := tx.QueryRowxContext(ctx,
		`INSERT INTO users (display_name, avatar_url) VALUES ($1, $2) RETURNING id, created_at`,
		u.DisplayName, u.AvatarURL,
	).Scan(&u.ID, &u.CreatedAt); err != nil {
		return User{}, err
	}

	id.UserID = u.ID
	if _, err := tx.NamedExecContext(ctx, `INSERT INTO auth_identities
		(user_id, provider, subject, access_token, refresh_token, token_expires_at, scope)
		VALUES (:user_id, :provider, :subject, :access_token, :refresh_token, :token_expires_at, :scope)`, id); err != nil {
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

	if _, err := tx.ExecContext(ctx,
		`UPDATE users SET display_name = $2, avatar_url = $3, last_login_at = NOW() WHERE id = $1`,
		u.ID, u.DisplayName, u.AvatarURL); err != nil {
		return err
	}
	if _, err := tx.NamedExecContext(ctx, `UPDATE auth_identities SET
		access_token = :access_token, refresh_token = :refresh_token,
		token_expires_at = :token_expires_at, scope = :scope
		WHERE provider = :provider AND subject = :subject`, id); err != nil {
		return err
	}
	return tx.Commit()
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

func (p *Postgres) IsTokenRevoked(ctx context.Context, jti uuid.UUID) (bool, error) {
	var revoked bool
	err := p.db.GetContext(ctx, &revoked, `SELECT EXISTS (SELECT 1 FROM revoked_tokens WHERE jti = $1)`, jti)
	return revoked, err
}

func (p *Postgres) one(ctx context.Context, query string, args ...any) (User, bool, error) {
	var u User
	err := p.db.GetContext(ctx, &u, query, args...)
	if errors.Is(err, sql.ErrNoRows) {
		return User{}, false, nil
	}
	return u, err == nil, err
}
