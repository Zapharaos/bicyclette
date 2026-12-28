package auth

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5/middleware"
	"github.com/go-chi/httprate"
	"go.uber.org/zap"
	"golang.org/x/crypto/bcrypt"
)

const (
	bcryptCost        = 12
	minPasswordLength = 10
)

// dummyHash is compared when the username is unknown, so a wrong username and a
// wrong password take the same time and nobody can probe which usernames exist.
var dummyHash, _ = bcrypt.GenerateFromPassword([]byte("bicyclette-dummy-password"), bcryptCost)

type PasswordLoginRequest struct {
	Username string `json:"username" validate:"required"`
	Password string `json:"password" validate:"required"`
}

// PasswordLogin signs in with username and password. Brute force is slowed by bcrypt, the /auth
// rate limit and the limits per account.
//
//	@Id			PasswordLogin
//	@Summary	Sign in with username and password
//	@Tags		Auth
//	@Accept		json
//	@Param		request	body		PasswordLoginRequest	true	"Credentials"
//	@Success	204		"Signed in: the session is in a cookie"
//	@Failure	400		"Missing username or password"
//	@Failure	401		{string}	string	"invalid-credentials"
//	@Failure	403		{string}	string	"account-blocked"
//	@Failure	429		"Too many attempts"
//	@Router		/api/v1/auth/password/login [post]
func (a *Auth) PasswordLogin(w http.ResponseWriter, r *http.Request) {
	var in PasswordLoginRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&in); err != nil || in.Username == "" || in.Password == "" {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	// The limit per address comes first: past it, attempts no longer count for the account, so nobody can
	// shut its owner out from a few addresses. Unknown usernames count too, not to stand out.
	account := strings.ToLower(strings.TrimSpace(in.Username))
	ip := httprate.CanonicalizeIP(middleware.GetClientIP(r.Context()))
	if a.addressTries.RespondOnLimit(w, r, account+" "+ip) || a.accountTries.RespondOnLimit(w, r, account) {
		return
	}
	user, hash, found, err := a.users.FindByUsername(r.Context(), strings.TrimSpace(in.Username))
	if err != nil {
		zap.L().Error("PasswordLogin", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	if !found {
		hash = dummyHash
	}
	if bcrypt.CompareHashAndPassword(hash, []byte(in.Password)) != nil || !found {
		http.Error(w, "invalid-credentials", http.StatusUnauthorized)
		return
	}
	if user.Blocked { // only said to someone who knows the password
		http.Error(w, "account-blocked", http.StatusForbidden)
		return
	}
	token, err := a.issueToken(user.ID, a.tokenTTL, false)
	if err != nil {
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	a.startSession(w, token, a.tokenTTL)
	w.WriteHeader(http.StatusNoContent)
}

type PasswordChangeRequest struct {
	Current string `json:"current" validate:"required"`
	New     string `json:"new" validate:"required"`
}

// ChangePassword replaces the signed-in rider's password and signs out their other sessions.
//
//	@Id				ChangePassword
//	@Summary		Change the password
//	@Description	Signs out every other session of the rider.
//	@Tags			User
//	@Accept			json
//	@Security		Session
//	@Param			request	body		PasswordChangeRequest	true	"Current and new password"
//	@Success		204
//	@Failure		400		{string}	string	"password-too-weak"
//	@Failure		403		{string}	string	"invalid-credentials"
//	@Failure		409		{string}	string	"no-password"
//	@Router			/api/v1/user/password [put]
func (a *Auth) ChangePassword(w http.ResponseWriter, r *http.Request) {
	var in PasswordChangeRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&in); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	s := r.Context().Value(ctxKey{}).(session)
	hash, err := a.users.PasswordHash(r.Context(), s.userID)
	if err != nil {
		zap.L().Error("ChangePassword", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	if hash == nil {
		http.Error(w, "no-password", http.StatusConflict) // signs in with SSO or Strava only
		return
	}
	if bcrypt.CompareHashAndPassword(hash, []byte(in.Current)) != nil {
		http.Error(w, "invalid-credentials", http.StatusForbidden) // not 401: the app signs out on a 401
		return
	}
	// bcrypt reads at most 72 bytes; longer would be silently cut.
	if n := utf8.RuneCountInString(in.New); n < minPasswordLength || len(in.New) > 72 || in.New == in.Current {
		http.Error(w, "password-too-weak", http.StatusBadRequest)
		return
	}
	newHash, err := bcrypt.GenerateFromPassword([]byte(in.New), bcryptCost)
	if err != nil {
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	if err := a.users.SetPassword(r.Context(), s.userID, newHash, s.jti, time.Now()); err != nil {
		zap.L().Error("ChangePassword: store", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
