package auth

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"go.uber.org/zap"
)

type ctxKey struct{}

// session is what a valid JWT says: who, which token, until when.
type session struct {
	userID    uuid.UUID
	jti       uuid.UUID
	issuedAt  time.Time
	expiresAt time.Time
}

// UserID returns the id of the signed-in user, set by Middleware.
func UserID(ctx context.Context) (uuid.UUID, bool) {
	s, ok := ctx.Value(ctxKey{}).(session)
	return s.userID, ok
}

func (a *Auth) issueToken(userID uuid.UUID) (string, error) {
	now := time.Now()
	return jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.RegisteredClaims{
		ID:        uuid.NewString(),
		Subject:   userID.String(),
		IssuedAt:  jwt.NewNumericDate(now),
		NotBefore: jwt.NewNumericDate(now),
		ExpiresAt: jwt.NewNumericDate(now.Add(a.tokenTTL)),
	}).SignedString(a.signingKey)
}

func (a *Auth) parseToken(raw string) (session, error) {
	var claims jwt.RegisteredClaims
	_, err := jwt.ParseWithClaims(raw, &claims, func(t *jwt.Token) (any, error) {
		// Only HMAC: refuses "alg: none" and algorithm-confusion tokens.
		if _, ok := t.Method.(*jwt.SigningMethodHMAC); !ok {
			return nil, fmt.Errorf("unexpected signing method %v", t.Header["alg"])
		}
		return a.signingKey, nil
	}, jwt.WithExpirationRequired())
	if err != nil {
		return session{}, err
	}
	userID, err := uuid.Parse(claims.Subject)
	if err != nil {
		return session{}, err
	}
	jti, err := uuid.Parse(claims.ID) // tokens without an id cannot be revoked, so they are refused
	if err != nil {
		return session{}, err
	}
	if claims.IssuedAt == nil {
		return session{}, errors.New("token without issue time") // a password change could not revoke it
	}
	return session{userID: userID, jti: jti, issuedAt: claims.IssuedAt.Time, expiresAt: claims.ExpiresAt.Time}, nil
}

// Middleware lets a request through only with a valid, not signed-out "Authorization: Bearer <jwt>".
func (a *Auth) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if !ok || raw == "" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		s, err := a.parseToken(raw)
		if err != nil {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		revoked, err := a.users.IsTokenRevoked(r.Context(), s.userID, s.jti, s.issuedAt)
		if err != nil {
			zap.L().Error("Cannot check token revocation", zap.Error(err))
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		if revoked {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), ctxKey{}, s)))
	})
}

// SignOut revokes the JWT the request came with: it stops working at once, on every device that holds it.
//
//	@Id			SignOut
//	@Summary	Sign out
//	@Tags		Auth
//	@Security	Bearer
//	@Success	204
//	@Failure	401	"Not signed in"
//	@Router		/api/v1/auth/sign-out [post]
func (a *Auth) SignOut(w http.ResponseWriter, r *http.Request) {
	s := r.Context().Value(ctxKey{}).(session)
	if err := a.users.RevokeToken(r.Context(), s.jti, s.expiresAt); err != nil {
		zap.L().Error("Cannot revoke token", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
