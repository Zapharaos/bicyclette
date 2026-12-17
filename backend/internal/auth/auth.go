// Package auth signs riders in with Strava and protects the API with JWTs.
//
// Flow (backend-driven, like purch's SSO): the browser goes to /auth/strava/login,
// Strava sends it back to /auth/strava/callback, the backend finds or creates the
// user and redirects to the frontend with a one-time code, which the frontend
// trades for the JWT at /auth/exchange, so the JWT never sits in a URL.
package auth

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/Zapharaos/bicyclette/backend/internal/users"
	"github.com/spf13/viper"
	"go.uber.org/zap"
	"golang.org/x/oauth2"
)

const (
	providerStrava = "strava"
	stateTTL       = 10 * time.Minute
	ticketTTL      = time.Minute
)

// Auth holds the sign-in configuration and the user store.
type Auth struct {
	users        users.Store
	strava       *oauth2.Config
	sealer       *sealer
	signingKey   []byte
	tokenTTL     time.Duration
	registration bool
	appURL       string
	states       *onceStore
	tickets      *onceStore
}

// New builds Auth from the auth.* settings.
func New(store users.Store) (*Auth, error) {
	s, err := newSealer(viper.GetString("auth.token_encryption_key"))
	if err != nil {
		return nil, err
	}
	signingKey := viper.GetString("auth.jwt_signing_key")
	if signingKey == "" {
		return nil, errors.New("auth.jwt_signing_key is empty")
	}
	return &Auth{
		users:        store,
		strava:       newStravaConfig(),
		sealer:       s,
		signingKey:   []byte(signingKey),
		tokenTTL:     viper.GetDuration("auth.jwt_ttl"),
		registration: viper.GetBool("auth.registration.enabled"),
		appURL:       strings.TrimRight(viper.GetString("app.base_url"), "/"),
		states:       newOnceStore(),
		tickets:      newOnceStore(),
	}, nil
}

// StravaLogin redirects the browser to Strava's consent page.
//
//	@Id				StravaLogin
//	@Summary		Sign in with Strava
//	@Description	Browser navigation, not an API call: redirects to Strava's consent page.
//	@Tags			Auth
//	@Success		302
//	@Router			/api/v1/auth/strava/login [get]
func (a *Auth) StravaLogin(w http.ResponseWriter, r *http.Request) {
	state, err := randomToken()
	if err != nil {
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	a.states.put(state, providerStrava, stateTTL)
	http.Redirect(w, r, a.strava.AuthCodeURL(state, oauth2.SetAuthURLParam("approval_prompt", "auto")), http.StatusFound)
}

// StravaCallback finishes the sign-in and hands the frontend a one-time code.
// Every failure redirects to the login page with an error code it can explain.
//
//	@Id				StravaCallback
//	@Summary		Strava sign-in callback
//	@Description	Strava sends the browser here. Redirects to the app's /auth/callback?code=<one-time code>, or to /login?error=<reason>.
//	@Tags			Auth
//	@Param			state	query	string	true	"CSRF state from the login redirect"
//	@Param			code	query	string	false	"Authorization code"
//	@Param			scope	query	string	false	"Scopes the athlete granted"
//	@Param			error	query	string	false	"Set when the athlete refused"
//	@Success		302
//	@Router			/api/v1/auth/strava/callback [get]
func (a *Auth) StravaCallback(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	if _, ok := a.states.pop(q.Get("state")); !ok {
		a.toLogin(w, r, "expired") // unknown, replayed or stale state
		return
	}
	if q.Get("error") != "" || q.Get("code") == "" {
		a.toLogin(w, r, "denied") // the rider pressed Cancel on Strava
		return
	}

	ath, tok, err := stravaExchange(r.Context(), a.strava, q.Get("code"))
	if err != nil {
		zap.L().Warn("Strava sign-in: exchange failed", zap.Error(err))
		a.toLogin(w, r, "failed")
		return
	}

	identity, err := a.identity(ath, tok, q.Get("scope"))
	if err != nil {
		zap.L().Error("Strava sign-in: encrypt tokens", zap.Error(err))
		a.toLogin(w, r, "failed")
		return
	}
	profile := users.User{DisplayName: strings.TrimSpace(ath.Firstname + " " + ath.Lastname), AvatarURL: ath.Profile}

	user, found, err := a.users.FindByIdentity(r.Context(), providerStrava, identity.Subject)
	switch {
	case err != nil:
		zap.L().Error("Strava sign-in: find user", zap.Error(err))
		a.toLogin(w, r, "failed")
		return
	case found:
		profile.ID = user.ID
		identity.UserID = user.ID
		if err := a.users.RecordLogin(r.Context(), profile, identity); err != nil {
			zap.L().Error("Strava sign-in: record login", zap.Error(err))
			a.toLogin(w, r, "failed")
			return
		}
		user.DisplayName, user.AvatarURL = profile.DisplayName, profile.AvatarURL
	case !a.registration:
		a.toLogin(w, r, "signups-closed")
		return
	default:
		if user, err = a.users.Create(r.Context(), profile, identity); err != nil {
			zap.L().Error("Strava sign-in: create user", zap.Error(err))
			a.toLogin(w, r, "failed")
			return
		}
		zap.L().Info("New rider signed up", zap.String("user", user.ID.String()))
	}

	jwtToken, err := a.issueToken(user.ID, user.MustChangePassword)
	if err != nil {
		a.toLogin(w, r, "failed")
		return
	}
	ticket, err := randomToken()
	if err != nil {
		a.toLogin(w, r, "failed")
		return
	}
	a.tickets.put(ticket, jwtToken, ticketTTL)
	http.Redirect(w, r, a.appURL+"/auth/callback?code="+url.QueryEscape(ticket), http.StatusFound)
}

type ExchangeRequest struct {
	Code string `json:"code" validate:"required"`
}

type ExchangeResponse struct {
	Token string `json:"token" validate:"required"`
}

// Exchange trades the one-time code from the callback redirect for the JWT.
//
//	@Id			Exchange
//	@Summary	Trade the one-time code for a session
//	@Tags		Auth
//	@Accept		json
//	@Produce	json
//	@Param		request	body		ExchangeRequest	true	"One-time code"
//	@Success	200		{object}	ExchangeResponse
//	@Failure	400		"No code"
//	@Failure	401		"Unknown, used or expired code"
//	@Router		/api/v1/auth/exchange [post]
func (a *Auth) Exchange(w http.ResponseWriter, r *http.Request) {
	var req ExchangeRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&req); err != nil || req.Code == "" {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	token, ok := a.tickets.pop(req.Code)
	if !ok {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	writeJSON(w, ExchangeResponse{Token: token})
}

func (a *Auth) identity(ath athlete, tok *oauth2.Token, scope string) (users.Identity, error) {
	access, err := a.sealer.seal(tok.AccessToken)
	if err != nil {
		return users.Identity{}, err
	}
	refresh, err := a.sealer.seal(tok.RefreshToken)
	if err != nil {
		return users.Identity{}, err
	}
	return users.Identity{
		Provider:       providerStrava,
		Subject:        strconv.FormatInt(ath.ID, 10),
		AccessToken:    access,
		RefreshToken:   refresh,
		TokenExpiresAt: tok.Expiry,
		Scope:          scope,
	}, nil
}

func (a *Auth) toLogin(w http.ResponseWriter, r *http.Request, reason string) {
	http.Redirect(w, r, a.appURL+"/login?error="+reason, http.StatusFound)
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}
