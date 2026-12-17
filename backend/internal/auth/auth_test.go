package auth

import (
	"context"
	"encoding/json"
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
}

func newMemStore() *memStore {
	return &memStore{users: map[uuid.UUID]users.User{}, identities: map[string]users.Identity{}, revoked: map[uuid.UUID]bool{}, passwords: map[uuid.UUID][]byte{}}
}

func (m *memStore) RevokeToken(_ context.Context, jti uuid.UUID, _ time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.revoked[jti] = true
	return nil
}

func (m *memStore) IsTokenRevoked(_ context.Context, jti uuid.UUID) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.revoked[jti], nil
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

func (m *memStore) SetPassword(_ context.Context, id uuid.UUID, hash []byte) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.passwords[id] = hash
	u := m.users[id]
	u.MustChangePassword = false
	m.users[id] = u
	return nil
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
	if id.AccessToken != nil {
		m.identities[id.Provider+"/"+id.Subject] = id
	}
	return nil
}

// fakeStrava answers the token endpoint like Strava does.
func fakeStrava(t *testing.T) *httptest.Server {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		if r.Form.Get("code") != "good-code" || r.Form.Get("client_secret") != "secret" {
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
	srv    *httptest.Server
	claims map[string]any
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
	t.Cleanup(f.srv.Close)
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"issuer": f.srv.URL, "authorization_endpoint": f.srv.URL + "/authorize", "token_endpoint": f.srv.URL + "/token",
			"jwks_uri": f.srv.URL + "/jwks", "id_token_signing_alg_values_supported": []string{"RS256"},
		})
	})
	mux.HandleFunc("/jwks", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{{Key: &key.PublicKey, KeyID: "k1", Algorithm: "RS256", Use: "sig"}}})
	})
	mux.HandleFunc("/token", func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		if r.Form.Get("code_verifier") == "" {
			w.WriteHeader(http.StatusBadRequest) // PKCE is required
			return
		}
		claims := map[string]any{"iss": f.srv.URL, "aud": "bicyclette", "exp": time.Now().Add(time.Hour).Unix(),
			"iat": time.Now().Unix(), "nonce": r.Form.Get("code")}
		for k, v := range f.claims {
			claims[k] = v
		}
		payload, _ := json.Marshal(claims)
		jws, _ := signer.Sign(payload)
		idToken, _ := jws.CompactSerialize()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"token_type": "Bearer", "access_token": "oidc-access", "id_token": idToken, "expires_in": 3600})
	})
	return f
}

type testEnv struct {
	a      *Auth
	store  *memStore
	oidc   *fakeOIDC
	router http.Handler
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
	r.Post("/api/v1/auth/password/login", a.PasswordLogin)
	r.Group(func(r chi.Router) {
		r.Use(a.Middleware)
		r.Get("/api/v1/user/me", func(http.ResponseWriter, *http.Request) {})
		r.Get("/api/v1/admin/users", func(http.ResponseWriter, *http.Request) {})
		r.Put("/api/v1/user/password", a.ChangePassword)
		r.Post("/auth/{provider}/link", a.Link)
		r.Delete("/user/identities/{provider}", a.Unlink)
	})
	return &testEnv{a: a, store: store, oidc: idp, router: r}
}

func (e *testEnv) do(method, path, token string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, nil)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	e.router.ServeHTTP(rec, req)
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

// token trades the callback's one-time code for the JWT.
func (e *testEnv) token(t *testing.T, loc *url.URL) (string, session) {
	t.Helper()
	if loc.Path != "/auth/callback" {
		t.Fatalf("redirected to %s", loc)
	}
	rec := httptest.NewRecorder()
	e.a.Exchange(rec, httptest.NewRequest("POST", "/api/v1/auth/exchange", strings.NewReader(`{"code":"`+loc.Query().Get("code")+`"}`)))
	var resp exchangeResponse
	if err := json.NewDecoder(rec.Body).Decode(&resp); err != nil || resp.Token == "" {
		t.Fatalf("exchange: %d %v", rec.Code, err)
	}
	sess, err := e.a.parseToken(resp.Token)
	if err != nil {
		t.Fatal(err)
	}
	return resp.Token, sess
}

func TestStravaSignInCreatesUserAndHandsOffToken(t *testing.T) {
	e := newTestAuth(t, nil)

	loc := e.signIn(t, providerStrava, "good-code")
	_, sess := e.token(t, loc)

	// The one-time code gives the JWT once.
	rec := httptest.NewRecorder()
	e.a.Exchange(rec, httptest.NewRequest("POST", "/", strings.NewReader(`{"code":"`+loc.Query().Get("code")+`"}`)))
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

func TestSignUpRules(t *testing.T) {
	for name, tc := range map[string]struct {
		override map[string]any
		provider string
		want     string // login error, "" = signed in
	}{
		"registration closed":       {map[string]any{"auth.registration.enabled": false}, providerStrava, "signups-closed"},
		"Strava sign-up off":        {map[string]any{"auth.strava.sign_up": false}, providerStrava, "signups-closed"},
		"Strava sign-in off":        {map[string]any{"auth.strava.sign_in": false}, providerStrava, "provider-disabled"},
		"OIDC open with Strava off": {map[string]any{"auth.strava.sign_up": false}, providerOIDC, ""},
		"OIDC disabled":             {map[string]any{"auth.oidc.enabled": false}, providerOIDC, "provider-disabled"},
		"unknown provider":          {nil, "github", "provider-disabled"},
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
	delete(e.oidc.claims, "email_verified") // tinyauth + LDAP may not send it
	_, sess := e.token(t, e.signIn(t, providerOIDC, ""))
	if u := e.store.users[sess.userID]; u.Email == nil {
		t.Fatal("trusted email not stored")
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
	var resp linkResponse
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
	valid, _ := a.issueToken(userID, false)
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
		header string
		want   int
	}{
		"valid":      {"Bearer " + valid, http.StatusOK},
		"missing":    {"", http.StatusUnauthorized},
		"alg none":   {"Bearer " + none, http.StatusUnauthorized},
		"expired":    {"Bearer " + expired, http.StatusUnauthorized},
		"not bearer": {valid, http.StatusUnauthorized},
	} {
		t.Run(name, func(t *testing.T) {
			req := httptest.NewRequest("GET", "/api/v1/user/me", nil)
			if tc.header != "" {
				req.Header.Set("Authorization", tc.header)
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
	token, _ := a.issueToken(uuid.New(), false)
	other, _ := a.issueToken(uuid.New(), false)

	call := func(h http.Handler, method, path, tok string) int {
		req := httptest.NewRequest(method, path, nil)
		req.Header.Set("Authorization", "Bearer "+tok)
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

// seedAdmin adds the default admin account, as the migration does.
func (e *testEnv) seedAdmin(t *testing.T) users.User {
	t.Helper()
	hash, _ := bcrypt.GenerateFromPassword([]byte("admin"), bcrypt.MinCost)
	name := "admin"
	e.store.mu.Lock()
	defer e.store.mu.Unlock()
	u := users.User{ID: uuid.New(), DisplayName: "Admin", Username: &name, HasPassword: true, MustChangePassword: true}
	e.store.users[u.ID] = u
	e.store.passwords[u.ID] = hash
	return u
}

func (e *testEnv) call(method, path, token, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	e.router.ServeHTTP(rec, req)
	return rec
}

func TestDefaultAdminMustChangePasswordFirst(t *testing.T) {
	e := newTestAuth(t, nil)
	admin := e.seedAdmin(t)

	// Wrong password and unknown user get the same answer.
	for _, body := range []string{`{"username":"admin","password":"nope"}`, `{"username":"nobody","password":"admin"}`} {
		if rec := e.call("POST", "/api/v1/auth/password/login", "", body); rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s = %d, want 401", body, rec.Code)
		}
	}

	rec := e.call("POST", "/api/v1/auth/password/login", "", `{"username":"ADMIN","password":"admin"}`)
	var login tokenResponse
	if err := json.NewDecoder(rec.Body).Decode(&login); err != nil || !login.MustChangePassword {
		t.Fatalf("login = %d %+v %v", rec.Code, login, err)
	}

	// Until the password changes, only /user/me, the change itself and sign-out work.
	if rec := e.call("GET", "/api/v1/admin/users", login.Token, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("admin page with default password = %d, want 403", rec.Code)
	}
	if rec := e.call("GET", "/api/v1/user/me", login.Token, ""); rec.Code != http.StatusOK {
		t.Fatalf("me = %d", rec.Code)
	}

	for _, body := range []string{
		`{"current":"wrong","new":"a-long-enough-password"}`, // wrong current password
		`{"current":"admin","new":"short"}`,                  // too short
	} {
		if rec := e.call("PUT", "/api/v1/user/password", login.Token, body); rec.Code < 400 {
			t.Fatalf("%s accepted", body)
		}
	}

	rec = e.call("PUT", "/api/v1/user/password", login.Token, `{"current":"admin","new":"a-long-enough-password"}`)
	var changed tokenResponse
	if err := json.NewDecoder(rec.Body).Decode(&changed); err != nil || changed.Token == "" || changed.MustChangePassword {
		t.Fatalf("change = %d %+v %v", rec.Code, changed, err)
	}
	if rec := e.call("GET", "/api/v1/admin/users", changed.Token, ""); rec.Code != http.StatusOK {
		t.Fatalf("admin page after change = %d", rec.Code)
	}
	if rec := e.call("GET", "/api/v1/user/me", login.Token, ""); rec.Code != http.StatusUnauthorized {
		t.Fatalf("default-password session after change = %d, want 401", rec.Code)
	}
	if e.store.users[admin.ID].MustChangePassword {
		t.Fatal("flag not lifted")
	}

	// The old password is gone, the new one works.
	if rec := e.call("POST", "/api/v1/auth/password/login", "", `{"username":"admin","password":"admin"}`); rec.Code != http.StatusUnauthorized {
		t.Fatalf("old password = %d", rec.Code)
	}
	if rec := e.call("POST", "/api/v1/auth/password/login", "", `{"username":"admin","password":"a-long-enough-password"}`); rec.Code != http.StatusOK {
		t.Fatalf("new password = %d", rec.Code)
	}
}
