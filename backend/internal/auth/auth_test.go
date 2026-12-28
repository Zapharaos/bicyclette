package auth

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"crypto/rand"
	"crypto/rsa"

	"github.com/Zapharaos/bicyclette/backend/internal/users"
	"github.com/go-chi/chi/v5"
	"github.com/go-jose/go-jose/v4"
	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"github.com/spf13/viper"
	"golang.org/x/crypto/bcrypt"
)

// memStore is an in-memory users.Store.
type memStore struct {
	mu         sync.Mutex
	users      map[uuid.UUID]users.User
	identities map[string]users.Identity
	revoked    map[uuid.UUID]bool
	passwords  map[uuid.UUID][]byte
	cutoffs    map[uuid.UUID]cutoff
	ssoEnded   map[uuid.UUID]time.Time
}

func (m *memStore) DueForRecheck(context.Context, uuid.UUID, time.Duration) (users.Identity, bool, error) {
	return users.Identity{}, false, nil // the tests call recheckNow themselves
}

func (m *memStore) ReplaceRefreshToken(_ context.Context, id users.Identity, refreshToken []byte) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	id.RefreshToken = refreshToken
	m.identities[id.Provider+"/"+id.Subject] = id
	return nil
}

func (m *memStore) EndSSOSessions(_ context.Context, id users.Identity, at time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.ssoEnded[id.UserID] = at
	return nil
}

// cutoff refuses the JWTs issued before at, except keep.
type cutoff struct {
	keep uuid.UUID
	at   time.Time
}

func newMemStore() *memStore {
	return &memStore{users: map[uuid.UUID]users.User{}, identities: map[string]users.Identity{}, revoked: map[uuid.UUID]bool{}, passwords: map[uuid.UUID][]byte{}, cutoffs: map[uuid.UUID]cutoff{}, ssoEnded: map[uuid.UUID]time.Time{}}
}

func (m *memStore) RevokeToken(_ context.Context, jti uuid.UUID, _ time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.revoked[jti] = true
	return nil
}

func (m *memStore) IsTokenRevoked(_ context.Context, userID, jti uuid.UUID, issuedAt time.Time, sso bool) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	c := m.cutoffs[userID]
	return m.revoked[jti] || sso && m.ssoEnded[userID].After(issuedAt) || c.at.After(issuedAt) && c.keep != jti, nil
}

func (m *memStore) Get(_ context.Context, id uuid.UUID) (users.User, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	u, ok := m.users[id]
	return u, ok, nil
}

func (m *memStore) FindByIdentity(_ context.Context, provider, subject string) (users.User, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	id, ok := m.identities[provider+"/"+subject]
	if !ok {
		return users.User{}, false, nil
	}
	return m.users[id.UserID], true, nil
}

func (m *memStore) Create(_ context.Context, u users.User, id users.Identity) (users.User, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	u.ID = uuid.New()
	id.UserID = u.ID
	m.users[u.ID] = u
	m.identities[id.Provider+"/"+id.Subject] = id
	return u, nil
}

func (m *memStore) FindByEmail(_ context.Context, email string) (users.User, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, u := range m.users {
		if u.Email != nil && strings.EqualFold(*u.Email, email) {
			return u, true, nil
		}
	}
	return users.User{}, false, nil
}

func (m *memStore) Link(_ context.Context, id users.Identity) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.identities[id.Provider+"/"+id.Subject] = id
	return nil
}

func (m *memStore) Unlink(_ context.Context, userID uuid.UUID, provider string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for k, id := range m.identities {
		if id.UserID == userID && id.Provider == provider {
			delete(m.identities, k)
		}
	}
	return nil
}

func (m *memStore) Identity(_ context.Context, userID uuid.UUID, provider string) (users.Identity, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, id := range m.identities {
		if id.UserID == userID && id.Provider == provider {
			return id, true, nil
		}
	}
	return users.Identity{}, false, nil
}

func (m *memStore) Identities(_ context.Context, userID uuid.UUID) ([]users.Identity, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	ids := []users.Identity{}
	for _, id := range m.identities {
		if id.UserID == userID {
			ids = append(ids, id)
		}
	}
	return ids, nil
}

func (m *memStore) RecordLogin(_ context.Context, u users.User, id users.Identity) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if id.RefreshToken != nil {
		m.identities[id.Provider+"/"+id.Subject] = id
	}
	return nil
}

func (m *memStore) FindByUsername(_ context.Context, username string) (users.User, []byte, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, u := range m.users {
		if u.Username != nil && strings.EqualFold(*u.Username, username) && m.passwords[u.ID] != nil {
			return u, m.passwords[u.ID], true, nil
		}
	}
	return users.User{}, nil, false, nil
}

func (m *memStore) PasswordHash(_ context.Context, id uuid.UUID) ([]byte, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.passwords[id], nil
}

func (m *memStore) UpdateProfile(_ context.Context, id uuid.UUID, p users.Profile) (users.User, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	u := m.users[id]
	u.FirstName, u.LastName, u.AvatarURL = p.FirstName, p.LastName, p.AvatarURL
	m.users[id] = u
	return u, nil
}

func (m *memStore) SetPassword(_ context.Context, id uuid.UUID, hash []byte, keep uuid.UUID, at time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.passwords[id] = hash
	m.cutoffs[id] = cutoff{keep, at}
	return nil
}

// fakeStrava answers the token endpoint like Strava does.
func fakeStrava(t *testing.T) *httptest.Server {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		refresh := r.Form.Get("grant_type") == "refresh_token" && r.Form.Get("refresh_token") == "strava-refresh"
		if (r.Form.Get("code") != "good-code" && !refresh) || r.Form.Get("client_secret") != "secret" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"token_type": "Bearer", "access_token": "strava-access", "refresh_token": "strava-refresh", "expires_in": 21600,
			"athlete": map[string]any{"id": 42, "firstname": "Eddy", "lastname": "Rider", "profile": "https://example.test/a.jpg"},
		})
	}))
	t.Cleanup(srv.Close)
	return srv
}

// fakeOIDC is an OpenID Connect provider. The authorization code is the nonce, so the
// test drives both; the ID token carries the claims of the person signing in.
type fakeOIDC struct {
	refreshes int  // the only refresh token that works is "refresh-<refreshes>"
	withdrawn bool // the provider refuses to refresh
	srv       *httptest.Server
	claims    map[string]any
	issuer    string // announced by discovery
	// userinfo answers the userinfo endpoint; nil: the endpoint is down.
	userinfo map[string]any
}

func newFakeOIDC(t *testing.T) *fakeOIDC {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.RS256, Key: key},
		(&jose.SignerOptions{}).WithType("JWT").WithHeader("kid", "k1"))
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeOIDC{claims: map[string]any{"sub": "ldap-ana", "email": "ana@example.test", "email_verified": true, "name": "Ana"}}
	mux := http.NewServeMux()
	f.srv = httptest.NewServer(mux)
	f.issuer = f.srv.URL
	t.Cleanup(f.srv.Close)
	mux.HandleFunc("/userinfo", func(w http.ResponseWriter, _ *http.Request) {
		if f.userinfo == nil {
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(f.userinfo)
	})
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"issuer": f.issuer, "userinfo_endpoint": f.srv.URL + "/userinfo", "authorization_endpoint": f.srv.URL + "/authorize", "token_endpoint": f.srv.URL + "/token",
			"jwks_uri": f.srv.URL + "/jwks", "id_token_signing_alg_values_supported": []string{"RS256"},
		})
	})
	mux.HandleFunc("/jwks", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{{Key: &key.PublicKey, KeyID: "k1", Algorithm: "RS256", Use: "sig"}}})
	})
	mux.HandleFunc("/token", func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		if r.Form.Get("grant_type") == "refresh_token" {
			if r.Form.Get("refresh_token") != fmt.Sprint("refresh-", f.refreshes) || f.withdrawn {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusBadRequest)
				_, _ = w.Write([]byte(`{"error":"invalid_grant"}`))
				return
			}
			f.refreshes++ // each refresh token works once
		} else if r.Form.Get("code_verifier") == "" {
			w.WriteHeader(http.StatusBadRequest) // PKCE is required
			return
		}
		claims := map[string]any{"iss": f.issuer, "aud": "bicyclette", "exp": time.Now().Add(time.Hour).Unix(),
			"iat": time.Now().Unix(), "nonce": r.Form.Get("code")}
		for k, v := range f.claims {
			claims[k] = v
		}
		payload, _ := json.Marshal(claims)
		jws, _ := signer.Sign(payload)
		idToken, _ := jws.CompactSerialize()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"token_type": "Bearer", "access_token": "oidc-access", "id_token": idToken, "expires_in": 3600, "refresh_token": fmt.Sprint("refresh-", f.refreshes)})
	})
	return f
}

type testEnv struct {
	a      *Auth
	store  *memStore
	oidc   *fakeOIDC
	router http.Handler
	cookie *http.Cookie // the browser: the last flow started
}

func newTestAuth(t *testing.T, override map[string]any) *testEnv {
	t.Helper()
	viper.Reset()
	t.Cleanup(viper.Reset)
	strava := fakeStrava(t)
	idp := newFakeOIDC(t)
	cfg := map[string]any{
		"app.base_url":                     "http://app.test",
		"auth.jwt_signing_key":             "test-signing-key-test-signing-key",
		"auth.jwt_ttl":                     "1h",
		"auth.token_encryption_key":        "test-token-encryption-key-test-token-key",
		"auth.registration.enabled":        true,
		"auth.strava.sign_in":              true,
		"auth.strava.sign_up":              true,
		"auth.strava.client_id":            "id",
		"auth.strava.client_secret":        "secret",
		"auth.strava.redirect_url":         "http://app.test/api/v1/auth/strava/callback",
		"auth.strava.scope":                "read,activity:write",
		"auth.strava.auth_url":             strava.URL + "/oauth/authorize",
		"auth.strava.token_url":            strava.URL + "/oauth/token",
		"auth.oidc.enabled":                true,
		"auth.oidc.sign_up":                true,
		"auth.oidc.provider_name":          "Tinyauth",
		"auth.oidc.issuer_url":             idp.srv.URL,
		"auth.oidc.client_id":              "bicyclette",
		"auth.oidc.client_secret":          "oidc-secret",
		"auth.oidc.redirect_url":           "http://app.test/api/v1/auth/oidc/callback",
		"auth.oidc.require_verified_email": true,
	}
	for k, v := range override {
		cfg[k] = v
	}
	for k, v := range cfg {
		viper.Set(k, v)
	}
	store := newMemStore()
	a, err := New(store, nil)
	if err != nil {
		t.Fatal(err)
	}
	r := chi.NewRouter()
	r.Get("/auth/config", a.Config)
	r.Get("/auth/{provider}/login", a.Login)
	r.Get("/auth/{provider}/callback", a.Callback)
	r.Group(func(r chi.Router) {
		r.Use(a.Middleware)
		r.Post("/auth/{provider}/link", a.Link)
		r.Delete("/user/identities/{provider}", a.Unlink)
	})
	return &testEnv{a: a, store: store, oidc: idp, router: r}
}

func (e *testEnv) do(method, path, token string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, nil)
	if token != "" {
		req.AddCookie(&http.Cookie{Name: sessionCookie, Value: token})
	}
	if e.cookie != nil {
		req.AddCookie(e.cookie)
	}
	rec := httptest.NewRecorder()
	e.router.ServeHTTP(rec, req)
	for _, c := range rec.Result().Cookies() {
		e.cookie = c
	}
	return rec
}

// finish plays the provider: it sends the browser back to the callback for consent URL target.
func (e *testEnv) finish(t *testing.T, provider, target string, code string) *url.URL {
	t.Helper()
	consent, err := url.Parse(target)
	if err != nil || consent.Query().Get("state") == "" {
		t.Fatalf("no consent redirect: %q", target)
	}
	if provider == providerOIDC {
		code = consent.Query().Get("nonce") // see fakeOIDC
	}
	q := url.Values{"state": {consent.Query().Get("state")}, "code": {code}, "scope": {"read,activity:write"}}
	loc, _ := url.Parse(e.do("GET", "/auth/"+provider+"/callback?"+q.Encode(), "").Header().Get("Location"))
	return loc
}

// signIn runs login → callback and returns where the callback sent the browser.
func (e *testEnv) signIn(t *testing.T, provider, code string) *url.URL {
	t.Helper()
	target := e.do("GET", "/auth/"+provider+"/login", "").Header().Get("Location")
	if strings.HasPrefix(target, "http://app.test/login") {
		loc, _ := url.Parse(target)
		return loc
	}
	return e.finish(t, provider, target, code)
}

// exchange trades the code of the callback redirect, from a browser holding cookie (nil for none).
func (e *testEnv) exchange(loc *url.URL, cookie *http.Cookie) *httptest.ResponseRecorder {
	req := httptest.NewRequest("POST", "/api/v1/auth/exchange", strings.NewReader(`{"code":"`+loc.Query().Get("code")+`"}`))
	if cookie != nil {
		req.AddCookie(cookie)
	}
	rec := httptest.NewRecorder()
	e.a.Exchange(rec, req)
	return rec
}

// token trades the callback's one-time code for the JWT.
func (e *testEnv) token(t *testing.T, loc *url.URL) (string, session) {
	t.Helper()
	if loc.Path != "/auth/callback" {
		t.Fatalf("redirected to %s", loc)
	}
	rec := e.exchange(loc, e.cookie)
	token := sessionOf(rec)
	if rec.Code != http.StatusNoContent || token == "" {
		t.Fatalf("exchange: %d", rec.Code)
	}
	sess, err := e.a.parseToken(token)
	if err != nil {
		t.Fatal(err)
	}
	return token, sess
}

// sessionOf reads the JWT of the session cookie, "" without one the page's scripts cannot read.
func sessionOf(rec *httptest.ResponseRecorder) string {
	for _, c := range rec.Result().Cookies() {
		if c.Name == sessionCookie && c.HttpOnly && c.SameSite == http.SameSiteStrictMode && c.Path == "/api" {
			return c.Value
		}
	}
	return ""
}

func TestStravaSignInCreatesUserAndHandsOffToken(t *testing.T) {
	e := newTestAuth(t, nil)

	loc := e.signIn(t, providerStrava, "good-code")
	_, sess := e.token(t, loc)

	// The one-time code gives the JWT once.
	rec := e.exchange(loc, e.cookie)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("second exchange = %d, want 401", rec.Code)
	}

	if u := e.store.users[sess.userID]; u.DisplayName != "Eddy Rider" {
		t.Fatalf("user = %+v", u)
	}
	// Strava tokens are stored encrypted, and decrypt back.
	ident := e.store.identities["strava/42"]
	if strings.Contains(string(ident.AccessToken), "strava-access") {
		t.Fatal("access token stored in clear")
	}
	if plain, err := e.a.sealer.open(ident.RefreshToken); err != nil || plain != "strava-refresh" {
		t.Fatalf("refresh token = %q, %v", plain, err)
	}

	// Signing in again keeps the same account.
	e.token(t, e.signIn(t, providerStrava, "good-code"))
	if len(e.store.users) != 1 {
		t.Fatalf("%d users, want 1", len(e.store.users))
	}
}

func TestStravaTokenRefreshes(t *testing.T) {
	e := newTestAuth(t, nil)
	_, sess := e.token(t, e.signIn(t, providerStrava, "good-code"))
	if tok, err := e.a.StravaToken(context.Background(), sess.userID); err != nil || tok != "strava-access" {
		t.Fatalf("token = %q, %v", tok, err)
	}
	// Expired: refreshed at Strava, and the new expiry is stored.
	ident := e.store.identities["strava/42"]
	past := time.Now().Add(-time.Hour)
	ident.TokenExpiresAt = &past
	e.store.identities["strava/42"] = ident
	if tok, err := e.a.StravaToken(context.Background(), sess.userID); err != nil || tok != "strava-access" {
		t.Fatalf("refreshed token = %q, %v", tok, err)
	}
	if exp := e.store.identities["strava/42"].TokenExpiresAt; exp == nil || !exp.After(time.Now()) {
		t.Fatalf("expiry not stored: %v", exp)
	}
	if _, err := e.a.StravaToken(context.Background(), uuid.New()); !errors.Is(err, ErrStravaNotLinked) {
		t.Fatalf("unlinked rider: %v", err)
	}
}

func TestSignUpRules(t *testing.T) {
	for name, tc := range map[string]struct {
		override map[string]any
		provider string
		want     string // login error, "" = signed in
	}{
		"registration closed":               {map[string]any{"auth.registration.enabled": false}, providerStrava, "signups-closed"},
		"SSO open with registration closed": {map[string]any{"auth.registration.enabled": false}, providerOIDC, ""},
		"Strava sign-up off":                {map[string]any{"auth.strava.sign_up": false}, providerStrava, "signups-closed"},
		"Strava sign-in off":                {map[string]any{"auth.strava.sign_in": false}, providerStrava, "provider-disabled"},
		"OIDC open with Strava off":         {map[string]any{"auth.strava.sign_up": false}, providerOIDC, ""},
		"OIDC sign-up off":                  {map[string]any{"auth.oidc.sign_up": false}, providerOIDC, "signups-closed"},
		"OIDC disabled":                     {map[string]any{"auth.oidc.enabled": false}, providerOIDC, "provider-disabled"},
		"unknown provider":                  {nil, "github", "provider-disabled"},
	} {
		t.Run(name, func(t *testing.T) {
			e := newTestAuth(t, tc.override)
			loc := e.signIn(t, tc.provider, "good-code")
			if got := loc.Query().Get("error"); got != tc.want {
				t.Fatalf("error = %q, want %q (%s)", got, tc.want, loc)
			}
			if tc.want != "" && len(e.store.users) != 0 {
				t.Fatal("user created")
			}
		})
	}
}

func TestStravaSignUpOffStillLetsLinkedRidersIn(t *testing.T) {
	e := newTestAuth(t, map[string]any{"auth.strava.sign_up": false})
	_, _ = e.store.Create(context.Background(), users.User{DisplayName: "Eddy"}, users.Identity{Provider: "strava", Subject: "42"})
	e.token(t, e.signIn(t, providerStrava, "good-code"))
}

func TestOIDCSignIn(t *testing.T) {
	e := newTestAuth(t, nil)
	_, sess := e.token(t, e.signIn(t, providerOIDC, ""))
	u := e.store.users[sess.userID]
	if u.DisplayName != "Ana" || u.Email == nil || *u.Email != "ana@example.test" {
		t.Fatalf("user = %+v", u)
	}
	if _, ok := e.store.identities["oidc/ldap-ana"]; !ok {
		t.Fatal("identity not stored")
	}

	// A replayed callback is refused: the state is single use.
	target := e.do("GET", "/auth/oidc/login", "").Header().Get("Location")
	e.finish(t, providerOIDC, target, "")
	if loc := e.finish(t, providerOIDC, target, ""); loc.Query().Get("error") != "expired" {
		t.Fatalf("replay redirected to %s", loc)
	}
}

func TestOIDCMatchesVerifiedEmailOnly(t *testing.T) {
	e := newTestAuth(t, nil)
	email := "ANA@example.test"
	existing, _ := e.store.Create(context.Background(), users.User{DisplayName: "Ana", Email: &email}, users.Identity{Provider: "strava", Subject: "42"})

	// Unverified: never attached to the account owning that address.
	e.oidc.claims["email_verified"] = false
	_, sess := e.token(t, e.signIn(t, providerOIDC, ""))
	if sess.userID == existing.ID {
		t.Fatal("unverified email took over an account")
	}
	if u := e.store.users[sess.userID]; u.Email != nil {
		t.Fatalf("unverified email stored: %v", *u.Email)
	}

	// Verified: the existing account is linked, not duplicated.
	e2 := newTestAuth(t, map[string]any{"auth.registration.enabled": false})
	existing, _ = e2.store.Create(context.Background(), users.User{DisplayName: "Ana", Email: &email}, users.Identity{Provider: "strava", Subject: "42"})
	_, sess = e2.token(t, e2.signIn(t, providerOIDC, ""))
	if sess.userID != existing.ID || len(e2.store.users) != 1 {
		t.Fatalf("signed in as %s, want %s", sess.userID, existing.ID)
	}
}

func TestOIDCRequireVerifiedEmailOff(t *testing.T) {
	e := newTestAuth(t, map[string]any{"auth.oidc.require_verified_email": false})
	delete(e.oidc.claims, "email_verified") // a provider backed by LDAP may not send it
	_, sess := e.token(t, e.signIn(t, providerOIDC, ""))
	if u := e.store.users[sess.userID]; u.Email == nil {
		t.Fatal("trusted email not stored")
	}
}

func TestOIDCAllowedRoles(t *testing.T) {
	e := newTestAuth(t, map[string]any{"auth.oidc.roles_claim": "realm_access.roles", "auth.oidc.allowed_roles": []string{"riders"}})
	e.oidc.claims["realm_access"] = map[string]any{"roles": []any{"staff"}}
	if loc := e.signIn(t, providerOIDC, ""); loc.Query().Get("error") != "role-denied" {
		t.Fatalf("without the role: redirected to %s", loc)
	}
	e.oidc.claims["realm_access"] = map[string]any{"roles": []any{"staff", "riders"}}
	e.token(t, e.signIn(t, providerOIDC, ""))
}

// The roles are unknown, not empty: the sign-in fails and the managed roles stay.
func TestOIDCUserInfoDownKeepsTheRoles(t *testing.T) {
	e := newTestAuth(t, map[string]any{"auth.oidc.roles_claim": "groups", "auth.oidc.admin_roles": []string{"ops"}})
	store := memSettings{}
	e.a.store = store

	e.oidc.userinfo = map[string]any{"sub": "ldap-ana", "groups": []any{"ops"}}
	_, sess := e.token(t, e.signIn(t, providerOIDC, ""))
	key := "roles:" + sess.userID.String()
	if store[key] != "superadmin=superadmin" {
		t.Fatalf("roles from userinfo = %q", store[key])
	}

	for name, answer := range map[string]map[string]any{"down": nil, "another user": {"sub": "ldap-bob", "groups": []any{}}} {
		e.oidc.userinfo = answer
		if loc := e.signIn(t, providerOIDC, ""); loc.Query().Get("error") != "failed" {
			t.Fatalf("userinfo %s: redirected to %s", name, loc)
		}
		if store[key] != "superadmin=superadmin" {
			t.Fatalf("userinfo %s: roles = %q", name, store[key])
		}
	}

	// Roles in the ID token: userinfo is not needed.
	e.oidc.userinfo = nil
	e.oidc.claims["groups"] = []any{"staff"}
	e.token(t, e.signIn(t, providerOIDC, ""))
	if store[key] != "superadmin=" {
		t.Fatalf("roles from the ID token = %q", store[key])
	}
}

// Old roles must not survive a failed sync, except the last superadmin's.
func TestOIDCRoleSyncFailure(t *testing.T) {
	e := newTestAuth(t, map[string]any{"auth.oidc.roles_claim": "groups", "auth.oidc.admin_roles": []string{"ops"}})
	e.oidc.claims["groups"] = []any{"ops"}
	store := memSettings{"sync": "down"}
	e.a.store = store
	if loc := e.signIn(t, providerOIDC, ""); loc.Query().Get("error") != "failed" {
		t.Fatalf("sync down: redirected to %s", loc)
	}
	store["sync"] = "last"
	e.token(t, e.signIn(t, providerOIDC, ""))
}

func TestOIDCUserInfoCannotVerifyAnotherEmail(t *testing.T) {
	e := newTestAuth(t, nil)
	email := "ana@example.test"
	existing, _ := e.store.Create(context.Background(), users.User{DisplayName: "Ana", Email: &email}, users.Identity{Provider: "strava", Subject: "42"})

	delete(e.oidc.claims, "email_verified")
	e.oidc.userinfo = map[string]any{"sub": "ldap-ana", "email": "other@example.test", "email_verified": true}
	if _, sess := e.token(t, e.signIn(t, providerOIDC, "")); sess.userID == existing.ID {
		t.Fatal("email_verified of another address took over an account")
	}
}

func TestOIDCKeepsTheIssuerSlash(t *testing.T) {
	e := newTestAuth(t, nil)
	e.oidc.issuer = e.oidc.srv.URL + "/"

	viper.Set("auth.oidc.issuer_url", e.oidc.issuer)
	e.a.settings = SettingsFromConfig()
	e.token(t, e.signIn(t, providerOIDC, ""))

	e.a.store = memSettings{}
	rec := httptest.NewRecorder()
	e.a.SetSSO(rec, httptest.NewRequest("PUT", "/", strings.NewReader(fmt.Sprintf(`{"enabled":true,"issuerUrl":" %s ",
		"clientId":"bicyclette","redirectUrl":"http://app.test/api/v1/auth/oidc/callback"}`, e.oidc.issuer))))
	var got SSOSettings
	if err := json.NewDecoder(rec.Body).Decode(&got); err != nil || got.IssuerURL != e.oidc.issuer {
		t.Fatalf("saved issuer = %q, %v", got.IssuerURL, err)
	}
	e.token(t, e.signIn(t, providerOIDC, ""))
}

func first(roles []string, _ bool) []string { return roles }

func TestClaimRoles(t *testing.T) {
	claims := map[string]any{"groups": "a, b", "x.y": []any{"c"}, "realm_access": map[string]any{"roles": []any{"d", 1}}}
	for path, want := range map[string]string{"groups": "a,b", `x\.y`: "c", "realm_access.roles": "d", "missing": "", "": ""} {
		if got := strings.Join(first(claimRoles(claims, path)), ","); got != want {
			t.Errorf("claimRoles(%q) = %q, want %q", path, got, want)
		}
	}
}

func TestClaimRolesTellsNoneFromNotSent(t *testing.T) {
	claims := map[string]any{"empty": []any{}, "null": nil, "text": "", "number": 3}
	for path, want := range map[string]bool{"empty": true, "null": true, "text": true, "number": false, "missing": false, "empty.deeper": false} {
		if _, sent := claimRoles(claims, path); sent != want {
			t.Errorf("claimRoles(%q): sent = %v, want %v", path, sent, want)
		}
	}
}

func TestLinkAndUnlinkStrava(t *testing.T) {
	e := newTestAuth(t, map[string]any{"auth.strava.sign_up": false})
	token, sess := e.token(t, e.signIn(t, providerOIDC, ""))

	// Last way in: cannot be removed.
	if rec := e.do("DELETE", "/user/identities/oidc", token); rec.Code != http.StatusConflict {
		t.Fatalf("unlink last = %d, want 409", rec.Code)
	}

	rec := e.do("POST", "/auth/strava/link", token)
	var resp LinkResponse
	if err := json.NewDecoder(rec.Body).Decode(&resp); err != nil {
		t.Fatalf("link = %d %v", rec.Code, err)
	}
	if loc := e.finish(t, providerStrava, resp.URL, "good-code"); loc.Path != "/settings" || loc.Query().Get("linked") != "strava" {
		t.Fatalf("link redirected to %s", loc)
	}
	if id := e.store.identities["strava/42"]; id.UserID != sess.userID || id.AccessToken == nil {
		t.Fatalf("strava identity = %+v", id)
	}
	if len(e.store.users) != 1 {
		t.Fatal("linking created a user")
	}

	// Strava now signs this rider in, even with Strava sign-ups closed, and keeps their name.
	if _, s := e.token(t, e.signIn(t, providerStrava, "good-code")); s.userID != sess.userID {
		t.Fatal("Strava signed in someone else")
	}
	if name := e.store.users[sess.userID].DisplayName; name != "Ana" {
		t.Fatalf("name = %q, want Ana", name)
	}

	// Another rider cannot take the same athlete.
	e.oidc.claims["sub"], e.oidc.claims["email"] = "ldap-bob", "bob@example.test"
	bob, _ := e.token(t, e.signIn(t, providerOIDC, ""))
	_ = json.NewDecoder(e.do("POST", "/auth/strava/link", bob).Body).Decode(&resp)
	if loc := e.finish(t, providerStrava, resp.URL, "good-code"); loc.Query().Get("link_error") != "already-linked" {
		t.Fatalf("second link redirected to %s", loc)
	}

	if rec := e.do("DELETE", "/user/identities/strava", token); rec.Code != http.StatusNoContent {
		t.Fatalf("unlink = %d", rec.Code)
	}
	if _, ok := e.store.identities["strava/42"]; ok {
		t.Fatal("identity still linked")
	}
}

// A provider URL works only in the browser that asked for it: sent to someone else, it must
// not link their account to its author, nor sign them in as its author.
func TestFlowIsBoundToTheBrowser(t *testing.T) {
	e := newTestAuth(t, nil)
	token, _ := e.token(t, e.signIn(t, providerOIDC, ""))
	var resp LinkResponse
	_ = json.NewDecoder(e.do("POST", "/auth/strava/link", token).Body).Decode(&resp)
	if c := e.cookie; !c.HttpOnly || c.SameSite != http.SameSiteLaxMode || c.Path != "/api/v1/auth" {
		t.Fatalf("cookie = %+v", c)
	}
	mine := e.cookie

	for name, cookie := range map[string]*http.Cookie{"no flow": nil, "own flow": {Name: stateCookie, Value: "other"}} {
		e.cookie = cookie
		if loc := e.finish(t, providerStrava, resp.URL, "good-code"); loc.Query().Get("error") != "expired" {
			t.Fatalf("%s: redirected to %s", name, loc)
		}
		if _, ok := e.store.identities["strava/42"]; ok {
			t.Fatalf("%s: victim's Strava linked", name)
		}
	}
	e.cookie = mine
	if loc := e.finish(t, providerStrava, resp.URL, "good-code"); loc.Query().Get("linked") != "strava" {
		t.Fatalf("own browser: redirected to %s", loc)
	}
}

// The last step too: someone's one-time code, sent as a link, must not sign another browser in as them.
func TestCodeIsBoundToTheBrowser(t *testing.T) {
	e := newTestAuth(t, nil)
	loc := e.signIn(t, providerOIDC, "")
	for name, cookie := range map[string]*http.Cookie{"no cookie": nil, "own sign-in": {Name: ticketCookie, Value: "other"}} {
		if rec := e.exchange(loc, cookie); rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s: exchange = %d, want 401", name, rec.Code)
		}
	}
	e.token(t, loc) // the refused attempts did not use it up
}

// A provider that accepts the connection and never answers fails the sign-in, and does not hold up the next one.
func TestSilentProviderTimesOut(t *testing.T) {
	old := providerClient
	t.Cleanup(func() { providerClient = old })
	providerClient = &http.Client{Timeout: 200 * time.Millisecond}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	c, done := &oidcClient{}, make(chan error, 5)
	for range 5 {
		go func() {
			_, err := c.authURL(context.Background(), OIDCSettings{Enabled: true, IssuerURL: "http://" + l.Addr().String(), ClientID: "x", RedirectURL: "x"}, "s", "n", "v")
			done <- err
		}()
	}
	deadline := time.After(5 * time.Second)
	for range 5 {
		select {
		case err := <-done:
			if err == nil {
				t.Fatal("no error from a silent provider")
			}
		case <-deadline:
			t.Fatal("still waiting for a silent provider")
		}
	}
}

func TestBlockedRiderCannotSignIn(t *testing.T) {
	e := newTestAuth(t, nil)
	_, sess := e.token(t, e.signIn(t, providerOIDC, ""))
	name := "ana"
	u := e.store.users[sess.userID]
	u.Blocked, u.Username = true, &name
	e.store.users[u.ID] = u
	e.store.passwords[u.ID], _ = bcrypt.GenerateFromPassword([]byte("right-password"), bcrypt.MinCost)

	if loc := e.signIn(t, providerOIDC, ""); loc.Query().Get("error") != "blocked" {
		t.Fatalf("SSO: redirected to %s", loc)
	}
	for password, want := range map[string]int{"right-password": http.StatusForbidden, "wrong": http.StatusUnauthorized} {
		if rec := call(http.HandlerFunc(e.a.PasswordLogin), "POST", "/", "", `{"username":"ana","password":"`+password+`"}`); rec.Code != want {
			t.Fatalf("password %s = %d, want %d", password, rec.Code, want)
		}
	}
}

func TestLinkNeedsSignIn(t *testing.T) {
	e := newTestAuth(t, nil)
	if rec := e.do("POST", "/auth/strava/link", ""); rec.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous link = %d", rec.Code)
	}
}

func TestConfigListsEnabledProviders(t *testing.T) {
	e := newTestAuth(t, map[string]any{"auth.strava.sign_in": false})
	var cfg PublicConfig
	_ = json.NewDecoder(e.do("GET", "/auth/config", "").Body).Decode(&cfg)
	if len(cfg.SignIn) != 1 || cfg.SignIn[0].ID != "oidc" || cfg.SignIn[0].Name != "Tinyauth" {
		t.Fatalf("sign in = %+v", cfg.SignIn)
	}
	if strings.Join(cfg.Linkable, ",") != "oidc,strava" {
		t.Fatalf("linkable = %v", cfg.Linkable)
	}
}

func TestStravaCallbackFailures(t *testing.T) {
	e := newTestAuth(t, nil)
	if loc := e.signIn(t, providerStrava, "bad-code"); loc.Query().Get("error") != "failed" {
		t.Fatalf("bad code redirected to %s", loc)
	}
	loc, _ := url.Parse(e.do("GET", "/auth/strava/callback?state=forged&code=good-code", "").Header().Get("Location"))
	if loc.Query().Get("error") != "expired" {
		t.Fatalf("forged state redirected to %s", loc)
	}
	// A state issued for OIDC cannot finish a Strava sign-in.
	target, _ := url.Parse(e.do("GET", "/auth/oidc/login", "").Header().Get("Location"))
	loc, _ = url.Parse(e.do("GET", "/auth/strava/callback?code=good-code&state="+target.Query().Get("state"), "").Header().Get("Location"))
	if loc.Query().Get("error") != "expired" {
		t.Fatalf("cross-provider state redirected to %s", loc)
	}
}

func TestMiddleware(t *testing.T) {
	e := newTestAuth(t, nil)
	a := e.a
	userID := uuid.New()
	valid, _ := a.issueToken(userID, time.Hour, false)
	none, _ := jwt.NewWithClaims(jwt.SigningMethodNone, jwt.RegisteredClaims{
		ID: uuid.NewString(), Subject: userID.String(), ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour)),
	}).SignedString(jwt.UnsafeAllowNoneSignatureType)
	expired, _ := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.RegisteredClaims{
		ID: uuid.NewString(), Subject: userID.String(), ExpiresAt: jwt.NewNumericDate(time.Now().Add(-time.Minute)),
	}).SignedString(a.signingKey)

	protected := a.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if id, _ := UserID(r.Context()); id != userID {
			t.Errorf("user id = %s", id)
		}
	}))
	for name, tc := range map[string]struct {
		cookie string
		want   int
	}{
		"valid":    {valid, http.StatusOK},
		"missing":  {"", http.StatusUnauthorized},
		"alg none": {none, http.StatusUnauthorized},
		"expired":  {expired, http.StatusUnauthorized},
	} {
		t.Run(name, func(t *testing.T) {
			req := httptest.NewRequest("GET", "/api/v1/user/me", nil)
			if tc.cookie != "" {
				req.AddCookie(&http.Cookie{Name: sessionCookie, Value: tc.cookie})
			}
			rec := httptest.NewRecorder()
			protected.ServeHTTP(rec, req)
			if rec.Code != tc.want {
				t.Fatalf("status = %d, want %d", rec.Code, tc.want)
			}
		})
	}
}

func TestSignOutRevokesTheToken(t *testing.T) {
	e := newTestAuth(t, nil)
	a := e.a
	token, _ := a.issueToken(uuid.New(), time.Hour, false)
	other, _ := a.issueToken(uuid.New(), time.Hour, false)

	call := func(h http.Handler, method, path, tok string) int {
		req := httptest.NewRequest(method, path, nil)
		req.AddCookie(&http.Cookie{Name: sessionCookie, Value: tok})
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec.Code
	}
	ok := a.Middleware(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))

	if got := call(a.Middleware(http.HandlerFunc(a.SignOut)), "POST", "/api/v1/auth/sign-out", token); got != http.StatusNoContent {
		t.Fatalf("sign-out = %d", got)
	}
	if got := call(ok, "GET", "/api/v1/user/me", token); got != http.StatusUnauthorized {
		t.Fatalf("signed-out token = %d, want 401", got)
	}
	if got := call(ok, "GET", "/api/v1/user/me", other); got != http.StatusOK {
		t.Fatalf("other session = %d, want 200", got)
	}
}

// memSettings is an in-memory SettingStore.
type memSettings map[string]string

func (m memSettings) Setting(_ context.Context, key string) (string, bool, error) {
	v, ok := m[key]
	return v, ok, nil
}

func (m memSettings) SetSetting(_ context.Context, key, value string) error {
	m[key] = value
	return nil
}

// SyncRoles records the granted roles under "roles:<user id>".
func (m memSettings) SyncRoles(_ context.Context, userID uuid.UUID, managed, granted []string) error {
	switch m["sync"] {
	case "down":
		return errors.New("database down")
	case "last":
		return ErrLastSuperadmin
	}
	if granted != nil {
		m["held"] = "yes"
	}
	m["roles:"+userID.String()] = strings.Join(managed, ",") + "=" + strings.Join(granted, ",")
	return nil
}

func (m memSettings) LosesRoles(context.Context, uuid.UUID, []string) (bool, error) {
	return m["held"] != "", nil
}

func TestAdminSwitches(t *testing.T) {
	e := newTestAuth(t, map[string]any{"auth.strava.sign_up": false})
	e.a.store = memSettings{}
	put := func(body string) int {
		rec := httptest.NewRecorder()
		e.a.SetSwitches(rec, httptest.NewRequest("PUT", "/", strings.NewReader(body)))
		return rec.Code
	}

	// The config locks Strava sign-up off: the admin cannot turn it on.
	if got := put(`{"registration":true,"stravaSignIn":true,"stravaSignUp":true}`); got != http.StatusConflict {
		t.Fatalf("unlocking = %d, want 409", got)
	}

	// The admin turns Strava sign-in off: the button goes and the server refuses it.
	if got := put(`{"registration":true,"stravaSignIn":false,"stravaSignUp":false}`); got != http.StatusOK {
		t.Fatalf("save = %d", got)
	}
	var cfg PublicConfig
	_ = json.NewDecoder(e.do("GET", "/auth/config", "").Body).Decode(&cfg)
	if len(cfg.SignIn) != 1 || cfg.SignIn[0].ID != "oidc" {
		t.Fatalf("sign in = %+v", cfg.SignIn)
	}
	if loc := e.signIn(t, providerStrava, "good-code"); loc.Query().Get("error") != "provider-disabled" {
		t.Fatalf("Strava sign-in redirected to %s", loc)
	}
	// Linking Strava stays possible: ride upload needs it.
	if !strings.Contains(strings.Join(cfg.Linkable, ","), "strava") {
		t.Fatal("Strava no longer linkable")
	}

	// The admin closes sign-ups: a new SSO user is refused.
	if got := put(`{"registration":false,"stravaSignIn":false,"stravaSignUp":false}`); got != http.StatusOK {
		t.Fatalf("save = %d", got)
	}
	if loc := e.signIn(t, providerOIDC, ""); loc.Query().Get("error") != "signups-closed" {
		t.Fatalf("SSO sign-up redirected to %s", loc)
	}

	rec := httptest.NewRecorder()
	e.a.GetSwitches(rec, httptest.NewRequest("GET", "/", nil))
	var got AdminSwitches
	_ = json.NewDecoder(rec.Body).Decode(&got)
	if got.Registration || got.StravaSignIn || !got.Locked.StravaSignUp || got.Locked.StravaSignIn || !got.StravaAvailable {
		t.Fatalf("switches = %+v", got)
	}
}

// passwordEnv routes the password endpoints like the router does, with one account
// holding the password "admin".
func passwordEnv(t *testing.T) (*Auth, http.Handler) {
	t.Helper()
	e := newTestAuth(t, nil)
	a, store := e.a, e.store
	hash, _ := bcrypt.GenerateFromPassword([]byte("admin"), bcrypt.MinCost)
	name := "admin"
	u := users.User{ID: uuid.New(), DisplayName: "Admin", Username: &name, HasPassword: true}
	store.users[u.ID] = u
	store.passwords[u.ID] = hash

	r := chi.NewRouter()
	r.Post("/api/v1/auth/password/login", a.PasswordLogin)
	r.Group(func(r chi.Router) {
		r.Use(a.Middleware)
		r.Put("/api/v1/user/password", a.ChangePassword)
	})
	return a, r
}

func call(h http.Handler, method, path, token, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if token != "" {
		req.AddCookie(&http.Cookie{Name: sessionCookie, Value: token})
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestPasswordSignInAndChange(t *testing.T) {
	_, h := passwordEnv(t)

	// Wrong password and unknown user get the same answer.
	for _, body := range []string{`{"username":"admin","password":"nope"}`, `{"username":"nobody","password":"admin"}`} {
		if rec := call(h, "POST", "/api/v1/auth/password/login", "", body); rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s = %d, want 401", body, rec.Code)
		}
	}

	rec := call(h, "POST", "/api/v1/auth/password/login", "", `{"username":"ADMIN","password":"admin"}`)
	login := sessionOf(rec)
	if login == "" || rec.Body.Len() != 0 {
		t.Fatalf("login = %d %q", rec.Code, rec.Body)
	}

	for body, want := range map[string]int{
		`{"current":"wrong","new":"a-long-enough-password"}`: http.StatusForbidden, // not 401: it would sign the rider out
		`{"current":"admin","new":"short"}`:                  http.StatusBadRequest,
	} {
		if rec := call(h, "PUT", "/api/v1/user/password", login, body); rec.Code != want {
			t.Fatalf("%s = %d, want %d", body, rec.Code, want)
		}
	}
	other := sessionOf(call(h, "POST", "/api/v1/auth/password/login", "", `{"username":"admin","password":"admin"}`))
	if rec := call(h, "PUT", "/api/v1/user/password", login, `{"current":"admin","new":"a-long-enough-password"}`); rec.Code != http.StatusNoContent {
		t.Fatalf("change = %d", rec.Code)
	}
	// The other session is signed out, the one that changed the password stays (it gets a 403, not a 401).
	if rec := call(h, "PUT", "/api/v1/user/password", other, `{"current":"wrong"}`); rec.Code != http.StatusUnauthorized {
		t.Fatalf("other session = %d, want 401", rec.Code)
	}
	if rec := call(h, "PUT", "/api/v1/user/password", login, `{"current":"wrong"}`); rec.Code != http.StatusForbidden {
		t.Fatalf("this session = %d, want 403", rec.Code)
	}
	if rec := call(h, "POST", "/api/v1/auth/password/login", "", `{"username":"admin","password":"admin"}`); rec.Code != http.StatusUnauthorized {
		t.Fatalf("old password = %d", rec.Code)
	}
	if rec := call(h, "POST", "/api/v1/auth/password/login", "", `{"username":"admin","password":"a-long-enough-password"}`); rec.Code != http.StatusNoContent {
		t.Fatalf("new password = %d", rec.Code)
	}
}

func TestSSOSettingsFromAdminPanel(t *testing.T) {
	e := newTestAuth(t, nil)
	store := memSettings{}
	e.a.store = store
	put := func(body string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		e.a.SetSSO(rec, httptest.NewRequest("PUT", "/", strings.NewReader(body)))
		return rec
	}
	for body, want := range map[string]string{
		`{"enabled":true,"issuerUrl":""}`:   "oidc-settings-incomplete",
		`{"iconUrl":"javascript:alert(1)"}`: "oidc-icon-url-invalid",
		`{"roleMapping":["no-colon"]}`:      "oidc-role-mapping-invalid",
	} {
		if rec := put(body); rec.Code != http.StatusBadRequest || strings.TrimSpace(rec.Body.String()) != want {
			t.Errorf("%s = %d %q, want 400 %s", body, rec.Code, rec.Body.String(), want)
		}
	}

	// Saved without a secret: the configured one is kept, sealed, and never answered.
	body := fmt.Sprintf(`{"enabled":true,"providerName":"Keycloak","iconUrl":"https://kc.test/i.png","issuerUrl":%q,
		"clientId":"bicyclette","redirectUrl":"http://app.test/api/v1/auth/oidc/callback","requireVerifiedEmail":true,
		"rolesClaim":"groups","adminRoles":["ops"],"roleMapping":["cyclists:admin"]}`, e.oidc.srv.URL)
	rec := put(body)
	var got SSOSettings
	if err := json.NewDecoder(rec.Body).Decode(&got); err != nil || rec.Code != http.StatusOK || !got.ClientSecretSet || got.ProviderName != "Keycloak" {
		t.Fatalf("save = %d %+v %v", rec.Code, got, err)
	}
	if strings.Contains(store[oidcKey], "oidc-secret") || strings.Contains(rec.Body.String(), "oidc-secret") {
		t.Fatal("client secret stored or answered in clear")
	}

	var cfg PublicConfig
	_ = json.NewDecoder(e.do("GET", "/auth/config", "").Body).Decode(&cfg)
	if cfg.SignIn[0].Name != "Keycloak" || cfg.SignIn[0].IconURL != "https://kc.test/i.png" {
		t.Fatalf("login button = %+v", cfg.SignIn[0])
	}

	// Sign-in uses the saved settings (and the kept secret), and syncs the mapped roles.
	e.oidc.claims["groups"] = []any{"cyclists"}
	_, sess := e.token(t, e.signIn(t, providerOIDC, ""))
	if roles := store["roles:"+sess.userID.String()]; roles != "superadmin,admin=admin" {
		t.Fatalf("synced roles = %q", roles)
	}
}

func TestMapRoles(t *testing.T) {
	s := OIDCSettings{AdminRoles: []string{"ops"}, RoleMapping: []string{"a:coach", "b : coach", "c:viewer"}}
	managed, granted := mapRoles([]string{"ops", "b"}, s)
	if strings.Join(managed, ",") != "superadmin,coach,viewer" || strings.Join(granted, ",") != "superadmin,coach" {
		t.Fatalf("managed %v granted %v", managed, granted)
	}
	if managed, _ := mapRoles([]string{"ops"}, OIDCSettings{}); managed != nil {
		t.Fatalf("nothing configured: managed %v", managed)
	}
}

func TestStravaAppFromAdminPanel(t *testing.T) {
	e := newTestAuth(t, nil)
	store := memSettings{}
	e.a.store = store
	put := func(body string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		e.a.SetStravaApp(rec, httptest.NewRequest("PUT", "/", strings.NewReader(body)))
		return rec
	}
	if rec := put(`{"clientId":"9"}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("no redirect URL = %d, want 400", rec.Code)
	}

	// Saved without a secret: the configured one is kept, sealed, and never answered.
	rec := put(`{"clientId":"777","redirectUrl":"http://app.test/api/v1/auth/strava/callback"}`)
	var got StravaApp
	if err := json.NewDecoder(rec.Body).Decode(&got); err != nil || rec.Code != http.StatusOK || got.ClientID != "777" || !got.ClientSecretSet {
		t.Fatalf("save = %d %+v %v", rec.Code, got, err)
	}
	if strings.Contains(store[stravaKey], `"secret":"secret"`) || strings.Contains(rec.Body.String(), `"secret"`) {
		t.Fatal("client secret stored or answered in clear")
	}

	// The sign-in redirect uses the saved app, and the whole sign-in still works.
	target := e.do("GET", "/auth/strava/login", "").Header().Get("Location")
	if !strings.Contains(target, "client_id=777") {
		t.Fatalf("redirect = %s", target)
	}
	e.token(t, e.signIn(t, providerStrava, "good-code"))

	// An empty client ID turns Strava off.
	put(`{"clientId":""}`)
	var cfg PublicConfig
	_ = json.NewDecoder(e.do("GET", "/auth/config", "").Body).Decode(&cfg)
	for _, p := range cfg.SignIn {
		if p.ID == providerStrava {
			t.Fatal("Strava still offered without an app")
		}
	}
}
