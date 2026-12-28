// Package users holds the accounts and the external identities they sign in with.
package users

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
)

// User is a rider account.
type User struct {
	ID          uuid.UUID `db:"id" json:"id" validate:"required"`
	DisplayName string    `db:"display_name" json:"displayName" validate:"required"`
	AvatarURL   string    `db:"avatar_url" json:"avatarUrl" validate:"required"`
	Email       *string   `db:"email" json:"email"`
	Username    *string   `db:"username" json:"username"`
	FirstName   string    `db:"first_name" json:"firstName" validate:"required"`
	LastName    string    `db:"last_name" json:"lastName" validate:"required"`
	// HasPassword: the account can sign in with username and password.
	HasPassword bool      `db:"has_password" json:"hasPassword" validate:"required"`
	CreatedAt   time.Time `db:"created_at" json:"createdAt" validate:"required"`
	// Blocked: an admin shut the account out, it can no longer sign in.
	Blocked bool `db:"blocked" json:"-"`
}

// Identity links a user to an account at a provider. Tokens are already encrypted;
// only providers whose API we call later (Strava) have them.
type Identity struct {
	UserID         uuid.UUID  `db:"user_id" json:"-"`
	Provider       string     `db:"provider" json:"provider" validate:"required"`
	Subject        string     `db:"subject" json:"-"`
	AccessToken    []byte     `db:"access_token" json:"-"`
	RefreshToken   []byte     `db:"refresh_token" json:"-"`
	TokenExpiresAt *time.Time `db:"token_expires_at" json:"-"`
	Scope          string     `db:"scope" json:"-"`
	CreatedAt      time.Time  `db:"created_at" json:"linkedAt" validate:"required"`
}

// Profile is what a rider edits about themself.
type Profile struct {
	Username  string `json:"username" validate:"required"`
	FirstName string `json:"firstName" validate:"required"`
	LastName  string `json:"lastName" validate:"required"`
	// AvatarURL is a data:image/ URL, "" for none.
	AvatarURL string `json:"avatarUrl" validate:"required"`
}

// ErrUsernameTaken: another rider already has this username.
var ErrUsernameTaken = errors.New("username taken")

// Store persists users and identities.
type Store interface {
	// Get returns the user with this id.
	Get(ctx context.Context, id uuid.UUID) (User, bool, error)
	// FindByIdentity returns the user linked to provider+subject.
	FindByIdentity(ctx context.Context, provider, subject string) (User, bool, error)
	// FindByEmail returns the user with this email, ignoring case.
	FindByEmail(ctx context.Context, email string) (User, bool, error)
	// Create stores a new user and its first identity, and returns the user.
	Create(ctx context.Context, u User, id Identity) (User, error)
	// RecordLogin fills a missing avatar and refreshes the identity tokens of a returning user.
	RecordLogin(ctx context.Context, u User, id Identity) error
	// Link adds an identity to an existing user.
	Link(ctx context.Context, id Identity) error
	// Unlink removes the user's identity at provider.
	Unlink(ctx context.Context, userID uuid.UUID, provider string) error
	// Identity returns the user's identity at provider, with its tokens.
	Identity(ctx context.Context, userID uuid.UUID, provider string) (Identity, bool, error)
	// Identities lists the providers the user can sign in with.
	Identities(ctx context.Context, userID uuid.UUID) ([]Identity, error)
	// FindByUsername returns the user with this username, ignoring case, and its password hash.
	FindByUsername(ctx context.Context, username string) (User, []byte, bool, error)
	// PasswordHash returns the user's password hash, nil when the account has no password.
	PasswordHash(ctx context.Context, id uuid.UUID) ([]byte, error)
	// UpdateProfile saves the rider's own names and picture and answers the updated user.
	// An empty username keeps the current one; ErrUsernameTaken when another rider has it.
	UpdateProfile(ctx context.Context, id uuid.UUID, p Profile) (User, error)
	// SetPassword stores a new password hash and refuses the user's JWTs issued before at, except keep.
	SetPassword(ctx context.Context, id uuid.UUID, hash []byte, keep uuid.UUID, at time.Time) error
	// RevokeToken refuses the JWT with this id from now until it expires.
	RevokeToken(ctx context.Context, jti uuid.UUID, expiresAt time.Time) error
	// IsTokenRevoked reports whether the user's JWT was signed out, by itself or by a password change, or the user
	// blocked, or for an SSO session, withdrawn by the provider.
	IsTokenRevoked(ctx context.Context, userID, jti uuid.UUID, issuedAt time.Time, sso bool) (bool, error)
	// DueForRecheck claims the user's SSO identity when its last check is older than every: one caller gets it.
	DueForRecheck(ctx context.Context, userID uuid.UUID, every time.Duration) (Identity, bool, error)
	// ReplaceRefreshToken stores the identity's new refresh token, unless a sign-in replaced it meanwhile.
	ReplaceRefreshToken(ctx context.Context, id Identity, refreshToken []byte) error
	// EndSSOSessions refuses the user's SSO sessions opened before at, unless they signed in again meanwhile.
	EndSSOSessions(ctx context.Context, id Identity, at time.Time) error
}
