// Package users holds the accounts and the external identities they sign in with.
package users

import (
	"context"
	"time"

	"github.com/google/uuid"
)

// User is a rider account.
type User struct {
	ID          uuid.UUID `db:"id" json:"id" validate:"required"`
	DisplayName string    `db:"display_name" json:"displayName" validate:"required"`
	AvatarURL   string    `db:"avatar_url" json:"avatarUrl" validate:"required"`
	Username    *string   `db:"username" json:"username"`
	// HasPassword: the account can sign in with username and password.
	HasPassword bool `db:"has_password" json:"hasPassword" validate:"required"`
	// MustChangePassword: the password is a known default and must be replaced first.
	MustChangePassword bool      `db:"must_change_password" json:"mustChangePassword" validate:"required"`
	CreatedAt          time.Time `db:"created_at" json:"createdAt" validate:"required"`
}

// Identity links a user to an account at a provider. Tokens are already encrypted.
type Identity struct {
	UserID         uuid.UUID `db:"user_id"`
	Provider       string    `db:"provider"`
	Subject        string    `db:"subject"`
	AccessToken    []byte    `db:"access_token"`
	RefreshToken   []byte    `db:"refresh_token"`
	TokenExpiresAt time.Time `db:"token_expires_at"`
	Scope          string    `db:"scope"`
}

// Store persists users and identities.
type Store interface {
	// Get returns the user with this id.
	Get(ctx context.Context, id uuid.UUID) (User, bool, error)
	// FindByIdentity returns the user linked to provider+subject.
	FindByIdentity(ctx context.Context, provider, subject string) (User, bool, error)
	// Create stores a new user and its first identity, and returns the user.
	Create(ctx context.Context, u User, id Identity) (User, error)
	// RecordLogin refreshes the profile and the identity tokens of a returning user.
	RecordLogin(ctx context.Context, u User, id Identity) error
	// FindByUsername returns the user with this username, ignoring case, and its password hash.
	FindByUsername(ctx context.Context, username string) (User, []byte, bool, error)
	// PasswordHash returns the user's password hash, nil when the account has no password.
	PasswordHash(ctx context.Context, id uuid.UUID) ([]byte, error)
	// SetPassword stores a new password hash and lifts the must-change flag.
	SetPassword(ctx context.Context, id uuid.UUID, hash []byte) error
	// RevokeToken refuses the JWT with this id from now until it expires.
	RevokeToken(ctx context.Context, jti uuid.UUID, expiresAt time.Time) error
	// IsTokenRevoked reports whether the JWT with this id was signed out.
	IsTokenRevoked(ctx context.Context, jti uuid.UUID) (bool, error)
}
