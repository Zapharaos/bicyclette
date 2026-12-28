// Package auth signs riders in with Strava or an OpenID Connect provider (Authelia,
// Authelia, Keycloak…) and protects the API with JWTs.
//
// Flow (backend-driven, like purch and fihub): the browser goes to
// /auth/{provider}/login, the provider sends it back to /auth/{provider}/callback,
// the backend finds, links or creates the user and redirects to the frontend with
// a one-time code, which the frontend trades at /auth/exchange for a session cookie
// holding the JWT, so the JWT never sits in a URL. A signed-in rider can also link another provider to
// their account (POST /auth/{provider}/link).
package auth

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/Zapharaos/bicyclette/backend/internal/users"
	"github.com/go-chi/chi/v5"
	"github.com/go-chi/httprate"
	"github.com/google/uuid"
	"github.com/spf13/viper"
	"go.uber.org/zap"
	"golang.org/x/oauth2"
)

const (
	providerStrava = "strava"
	providerOIDC   = "oidc"
	stateTTL       = 10 * time.Minute
	stateCookie    = "oauth_state"
	ticketCookie   = "oauth_ticket"
	ticketTTL      = time.Minute
)

// Auth holds the sign-in configuration and the user store.
type Auth struct {
	users      users.Store
	store      SettingStore // nil: the configuration alone decides
	settings   Settings
	oidc       *oidcClient
	sealer     *sealer
	signingKey []byte
	tokenTTL   time.Duration
	ssoTTL     time.Duration // of an SSO session that cannot be checked again
	appURL     string
	states     *onceStore
	tickets    *onceStore
	// Password attempts, per account from one address and per account from everywhere.
	addressTries, accountTries *httprate.RateLimiter
}

// New builds Auth from the auth.* settings; switches saved in the admin panel (settings) apply on top.
func New(store users.Store, settings SettingStore) (*Auth, error) {
	s, err := newSealer(viper.GetString("auth.token_encryption_key"))
	if err != nil {
		return nil, err
	}
	signingKey := viper.GetString("auth.jwt_signing_key")
	if signingKey == "" {
		return nil, errors.New("auth.jwt_signing_key is empty")
	}
	tokenTTL := viper.GetDuration("auth.jwt_ttl")
	ssoTTL := viper.GetDuration("auth.oidc.session_ttl")
	if ssoTTL <= 0 || ssoTTL > tokenTTL {
		ssoTTL = tokenTTL
	}
	return &Auth{
		users:      store,
		store:      settings,
		settings:   SettingsFromConfig(),
		oidc:       &oidcClient{},
		sealer:     s,
		signingKey: []byte(signingKey),
		tokenTTL:   tokenTTL,
		ssoTTL:     ssoTTL,
		appURL:     strings.TrimRight(viper.GetString("app.base_url"), "/"),
		states:     newOnceStore(),
		tickets:    newOnceStore(),
		// shortcut: counted in memory, so a restart forgets them; share them if several backends ever run.
		addressTries: httprate.NewRateLimiter(10, 15*time.Minute),
		accountTries: httprate.NewRateLimiter(100, 15*time.Minute),
	}, nil
}

// flowState is bound to the CSRF state of a sign-in or link in progress.
type flowState struct {
	Provider string    `json:"p"`
	Nonce    string    `json:"n,omitempty"`
	Verifier string    `json:"v,omitempty"`
	LinkUser uuid.UUID `json:"u,omitempty"` // set when a signed-in rider links this provider
}

// externalAccount is what a provider told us about the person who just authorized.
type externalAccount struct {
	identity users.Identity
	profile  users.User
	// emailVerified: the provider vouches for profile.Email, so it may match an existing account.
	emailVerified bool
	// roles the provider gives the person (OIDC roles claim).
	roles []string
	// rolesSent: the provider said which, even none.
	rolesSent bool
	// refreshToken lets the backend ask the provider again later (OIDC with offline_access).
	refreshToken string
}

// Login redirects the browser to the provider's sign-in page.
//
//	@Id				Login
//	@Summary		Sign in with a provider
//	@Description	Browser navigation, not an API call: redirects to the provider's sign-in page, or to /login?error=provider-disabled.
//	@Tags			Auth
//	@Param			provider	path	string	true	"strava or oidc"
//	@Success		302
//	@Router			/api/v1/auth/{provider}/login [get]
func (a *Auth) Login(w http.ResponseWriter, r *http.Request) {
	provider := chi.URLParam(r, "provider")
	if s, err := a.current(r.Context()); err != nil || !s.signInEnabled(provider) {
		a.toLogin(w, r, "provider-disabled")
		return
	}
	target, err := a.startFlow(r.Context(), w, flowState{Provider: provider})
	if err != nil {
		zap.L().Error("Sign-in: start", zap.String("provider", provider), zap.Error(err))
		a.toLogin(w, r, "provider-unavailable")
		return
	}
	http.Redirect(w, r, target, http.StatusFound)
}

type LinkResponse struct {
	URL string `json:"url" validate:"required"`
}

// Link starts linking a provider to the signed-in rider. It answers the provider URL
// to open: a plain link must not be able to start this.
//
//	@Id			Link
//	@Summary	Start linking a provider to the signed-in rider
//	@Tags		User
//	@Produce	json
//	@Security	Session
//	@Param		provider	path		string	true	"strava or oidc"
//	@Success	200			{object}	LinkResponse
//	@Failure	404			"Provider not linkable"
//	@Router		/api/v1/auth/{provider}/link [post]
func (a *Auth) Link(w http.ResponseWriter, r *http.Request) {
	provider := chi.URLParam(r, "provider")
	settings, err := a.current(r.Context())
	if err != nil {
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	if !settings.linkable(provider) {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	userID, _ := UserID(r.Context())
	target, err := a.startFlow(r.Context(), w, flowState{Provider: provider, LinkUser: userID})
	if err != nil {
		zap.L().Error("Link: start", zap.String("provider", provider), zap.Error(err))
		w.WriteHeader(http.StatusBadGateway)
		return
	}
	writeJSON(w, LinkResponse{URL: target})
}

// startFlow answers the provider URL to open, and ties it to this browser with a cookie:
// a URL sent to someone else must not sign them in, or link their account, for its author.
func (a *Auth) startFlow(ctx context.Context, w http.ResponseWriter, fs flowState) (string, error) {
	state, err := randomToken()
	if err != nil {
		return "", err
	}
	settings, err := a.current(ctx)
	if err != nil {
		return "", err
	}
	var target string
	switch fs.Provider {
	case providerStrava:
		target = stravaConfig(settings.Strava).AuthCodeURL(state, oauth2.SetAuthURLParam("approval_prompt", "auto"))
	case providerOIDC:
		if fs.Nonce, err = randomToken(); err != nil {
			return "", err
		}
		fs.Verifier = oauth2.GenerateVerifier()
		if target, err = a.oidc.authURL(ctx, settings.OIDC, state, fs.Nonce, fs.Verifier); err != nil {
			return "", err
		}
	default:
		return "", errors.New("unknown provider")
	}
	raw, _ := json.Marshal(fs)
	a.states.put(state, string(raw), stateTTL)
	a.setCookie(w, stateCookie, state, stateTTL)
	return target, nil
}

// setCookie keeps a one-time value in this browser, so that the step it belongs to refuses every other one.
func (a *Auth) setCookie(w http.ResponseWriter, name, value string, ttl time.Duration) {
	http.SetCookie(w, &http.Cookie{ //nolint:gosec // G124: Secure is on whenever the app is on https; plain http is local development
		Name: name, Value: value, Path: "/api/v1/auth", MaxAge: int(ttl.Seconds()),
		HttpOnly: true, Secure: strings.HasPrefix(a.appURL, "https://"),
		SameSite: http.SameSiteLaxMode, // Lax: the provider sends the browser back from another site
	})
}

// Callback finishes a sign-in or a link. Every failure redirects to a page that can explain it.
//
//	@Id				Callback
//	@Summary		Provider callback
//	@Description	The provider sends the browser here. Redirects to /auth/callback?code=<one-time code> after a sign-in, to /settings?linked=<provider> after a link, or to /login?error=<reason> (/settings?error=<reason>).
//	@Tags			Auth
//	@Param			provider	path	string	true	"strava or oidc"
//	@Param			state		query	string	true	"CSRF state from the login redirect"
//	@Param			code		query	string	false	"Authorization code"
//	@Param			error		query	string	false	"Set when the person refused"
//	@Success		302
//	@Router			/api/v1/auth/{provider}/callback [get]
func (a *Auth) Callback(w http.ResponseWriter, r *http.Request) {
	provider := chi.URLParam(r, "provider")
	q := r.URL.Query()

	if c, err := r.Cookie(stateCookie); err != nil || c.Value != q.Get("state") {
		a.toLogin(w, r, "expired") // started in another browser
		return
	}
	raw, ok := a.states.pop(q.Get("state"))
	var fs flowState
	if !ok || json.Unmarshal([]byte(raw), &fs) != nil || fs.Provider != provider {
		a.toLogin(w, r, "expired") // unknown, replayed, stale or cross-provider state
		return
	}
	fail := func(reason string, err error) {
		if err != nil {
			zap.L().Warn("Sign-in callback", zap.String("provider", provider), zap.String("reason", reason), zap.Error(err))
		}
		if fs.LinkUser != uuid.Nil {
			http.Redirect(w, r, a.appURL+"/settings?link_error="+url.QueryEscape(reason), http.StatusFound)
			return
		}
		a.toLogin(w, r, reason)
	}
	if q.Get("error") != "" || q.Get("code") == "" {
		fail("denied", nil) // the rider pressed Cancel at the provider
		return
	}

	var account externalAccount
	current, err := a.current(r.Context())
	if err == nil {
		switch provider {
		case providerStrava:
			account, err = a.stravaAccount(r.Context(), current.Strava, q.Get("code"), q.Get("scope"))
		case providerOIDC:
			account, err = a.oidc.account(r.Context(), current.OIDC, q.Get("code"), fs)
			if err == nil && account.refreshToken != "" && current.OIDC.offlineAccess() {
				account.identity.RefreshToken, err = a.sealer.seal(account.refreshToken)
			}
		}
	}
	if err != nil {
		var reason reasonError
		if errors.As(err, &reason) {
			fail(string(reason), nil)
		} else {
			fail("failed", err)
		}
		return
	}

	if fs.LinkUser != uuid.Nil {
		if reason, err := a.link(r.Context(), fs.LinkUser, account); reason != "" || err != nil {
			fail(reason, err)
			return
		}
		http.Redirect(w, r, a.appURL+"/settings?linked="+url.QueryEscape(provider), http.StatusFound)
		return
	}

	settings, err := a.current(r.Context())
	if err != nil {
		fail("failed", err)
		return
	}
	if !settings.signInEnabled(provider) {
		fail("provider-disabled", nil)
		return
	}
	user, reason, err := a.resolve(r.Context(), settings, account)
	if reason != "" || err != nil {
		fail(reason, err)
		return
	}
	if user.Blocked {
		fail("blocked", nil)
		return
	}
	sso, ttl := provider == providerOIDC, a.tokenTTL
	if sso {
		// Signing in with the old roles would keep rights the provider took away.
		if err := a.syncRoles(r.Context(), user.ID, account, settings.OIDC); errors.Is(err, reasonError("roles-missing")) {
			fail("roles-missing", err)
			return
		} else if err != nil {
			fail("failed", err)
			return
		}
		if account.identity.RefreshToken == nil {
			ttl = a.ssoTTL
		}
	}

	jwtToken, err := a.issueToken(user.ID, ttl, sso)
	if err != nil {
		fail("failed", err)
		return
	}
	ticket, err := randomToken()
	if err != nil {
		fail("failed", err)
		return
	}
	a.tickets.put(ticket, jwtToken, ticketTTL)
	a.setCookie(w, ticketCookie, ticket, ticketTTL)
	http.Redirect(w, r, a.appURL+"/auth/callback?code="+url.QueryEscape(ticket), http.StatusFound)
}

// resolve finds the rider for an external account: already linked, else the
// account with the same verified email (now linked), else a new account when
// sign-ups are open for this provider.
func (a *Auth) resolve(ctx context.Context, settings Settings, acc externalAccount) (users.User, string, error) {
	user, found, err := a.users.FindByIdentity(ctx, acc.identity.Provider, acc.identity.Subject)
	if err != nil {
		return users.User{}, "failed", err
	}
	if found {
		acc.copyPicture(ctx, user.AvatarURL)
		acc.profile.ID, acc.identity.UserID = user.ID, user.ID
		return user, "", a.users.RecordLogin(ctx, acc.profile, acc.identity)
	}

	if acc.emailVerified && acc.profile.Email != nil {
		user, found, err = a.users.FindByEmail(ctx, *acc.profile.Email)
		if err != nil {
			return users.User{}, "failed", err
		}
		if found {
			acc.identity.UserID = user.ID
			if err := a.users.Link(ctx, acc.identity); err != nil {
				return users.User{}, "failed", err
			}
			acc.copyPicture(ctx, user.AvatarURL)
			acc.profile.ID = user.ID
			return user, "", a.users.RecordLogin(ctx, acc.profile, acc.identity)
		}
	}

	if !settings.signUpEnabled(acc.identity.Provider) {
		return users.User{}, "signups-closed", nil
	}
	if !acc.emailVerified {
		acc.profile.Email = nil // never store an address nobody vouched for: it could later claim someone's account
	}
	acc.copyPicture(ctx, "")
	user, err = a.users.Create(ctx, acc.profile, acc.identity)
	if err != nil {
		return users.User{}, "failed", err
	}
	zap.L().Info("New rider signed up", zap.String("user", user.ID.String()), zap.String("provider", acc.identity.Provider))
	return user, "", nil
}

// copyPicture replaces the link to the provider's picture with a copy, when the rider has none yet.
func (acc *externalAccount) copyPicture(ctx context.Context, current string) {
	link := acc.profile.AvatarURL
	acc.profile.AvatarURL = ""
	if current == "" {
		acc.profile.AvatarURL = fetchPicture(ctx, link)
	}
}

// link attaches the external account to the signed-in rider.
func (a *Auth) link(ctx context.Context, userID uuid.UUID, acc externalAccount) (string, error) {
	owner, found, err := a.users.FindByIdentity(ctx, acc.identity.Provider, acc.identity.Subject)
	if err != nil {
		return "failed", err
	}
	acc.identity.UserID = userID
	acc.profile = users.User{ID: userID} // linking never renames the rider
	switch {
	case found && owner.ID != userID:
		return "already-linked", nil
	case found:
		return "", a.users.RecordLogin(ctx, acc.profile, acc.identity) // same account again: refresh its tokens
	}
	if ids, err := a.users.Identities(ctx, userID); err != nil {
		return "failed", err
	} else {
		for _, id := range ids {
			if id.Provider == acc.identity.Provider {
				return "provider-taken", nil // already linked to another account at this provider
			}
		}
	}
	return "", a.users.Link(ctx, acc.identity)
}

type ExchangeRequest struct {
	Code string `json:"code" validate:"required"`
}

// Exchange trades the one-time code from the callback redirect for the session cookie.
//
//	@Id			Exchange
//	@Summary	Trade the one-time code for a session
//	@Tags		Auth
//	@Accept		json
//	@Param		request	body		ExchangeRequest	true	"One-time code"
//	@Success	204		"Signed in: the session is in a cookie"
//	@Failure	400		"No code"
//	@Failure	401		"Unknown, used or expired code, or one made for another browser"
//	@Router		/api/v1/auth/exchange [post]
func (a *Auth) Exchange(w http.ResponseWriter, r *http.Request) {
	var req ExchangeRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&req); err != nil || req.Code == "" {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	if c, err := r.Cookie(ticketCookie); err != nil || c.Value != req.Code {
		w.WriteHeader(http.StatusUnauthorized) // a link from someone else, to sign this browser in as them
		return
	}
	token, ok := a.tickets.pop(req.Code)
	if !ok {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	s, err := a.parseToken(token)
	if err != nil {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	a.startSession(w, token, time.Until(s.expiresAt))
	w.WriteHeader(http.StatusNoContent)
}

// Unlink removes a provider from the signed-in rider, as long as another way to sign in remains.
//
//	@Id			Unlink
//	@Summary	Unlink a provider
//	@Tags		User
//	@Security	Session
//	@Param		provider	path	string	true	"strava or oidc"
//	@Success	204
//	@Failure	404	"Not linked"
//	@Failure	409	"It is the last way to sign in"
//	@Router		/api/v1/user/identities/{provider} [delete]
func (a *Auth) Unlink(w http.ResponseWriter, r *http.Request) {
	provider := chi.URLParam(r, "provider")
	userID, _ := UserID(r.Context())
	settings, err := a.current(r.Context())
	if err != nil {
		zap.L().Error("Unlink: settings", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	ids, err := a.users.Identities(r.Context(), userID)
	if err != nil {
		zap.L().Error("Unlink: identities", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	linked, remaining := false, false
	for _, id := range ids {
		if id.Provider == provider {
			linked = true
		} else if settings.signInEnabled(id.Provider) {
			remaining = true
		}
	}
	if !linked {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	if hash, err := a.users.PasswordHash(r.Context(), userID); err == nil && hash != nil {
		remaining = true
	}
	if !remaining {
		w.WriteHeader(http.StatusConflict) // it is the rider's last way in
		return
	}
	if err := a.users.Unlink(r.Context(), userID, provider); err != nil {
		zap.L().Error("Unlink", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// reasonError is a sign-in failure the login page can explain.
type reasonError string

func (e reasonError) Error() string { return string(e) }

func (a *Auth) toLogin(w http.ResponseWriter, r *http.Request, reason string) {
	http.Redirect(w, r, a.appURL+"/login?error="+url.QueryEscape(reason), http.StatusFound)
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}
