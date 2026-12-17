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

	"github.com/Zapharaos/bicyclette/backend/internal/users"
	"github.com/go-chi/chi/v5"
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

func (m *memStore) RecordLogin(_ context.Context, u users.User, id users.Identity) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.users[u.ID] = u
	m.identities[id.Provider+"/"+id.Subject] = id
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

func (m *memStore) SetPassword(_ context.Context, id uuid.UUID, hash []byte) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.passwords[id] = hash
	u := m.users[id]
	u.MustChangePassword = false
	m.users[id] = u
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

func newTestAuth(t *testing.T, registration bool) (*Auth, *memStore) {
	t.Helper()
	viper.Reset()
	t.Cleanup(viper.Reset)
	strava := fakeStrava(t)
	for k, v := range map[string]any{
		"app.base_url":              "http://app.test",
		"auth.jwt_signing_key":      "test-signing-key-test-signing-key",
		"auth.jwt_ttl":              "1h",
		"auth.token_encryption_key": "test-token-encryption-key-test-token-key",
		"auth.registration.enabled": registration,
		"auth.strava.client_id":     "id",
		"auth.strava.client_secret": "secret",
		"auth.strava.redirect_url":  "http://app.test/api/v1/auth/strava/callback",
		"auth.strava.scope":         "read,activity:write",
		"auth.strava.auth_url":      strava.URL + "/oauth/authorize",
		"auth.strava.token_url":     strava.URL + "/oauth/token",
	} {
		viper.Set(k, v)
	}
	store := newMemStore()
	a, err := New(store)
	if err != nil {
		t.Fatal(err)
	}
	return a, store
}

// signIn runs login → callback and returns the redirect the callback sent.
func signIn(t *testing.T, a *Auth, code string) *url.URL {
	t.Helper()
	rec := httptest.NewRecorder()
	a.StravaLogin(rec, httptest.NewRequest("GET", "/api/v1/auth/strava/login", nil))
	consent, _ := url.Parse(rec.Header().Get("Location"))
	if got := consent.Query().Get("scope"); got != "read,activity:write" {
		t.Fatalf("scope = %q", got)
	}

	rec = httptest.NewRecorder()
	q := url.Values{"state": {consent.Query().Get("state")}, "code": {code}, "scope": {"read,activity:write"}}
	a.StravaCallback(rec, httptest.NewRequest("GET", "/api/v1/auth/strava/callback?"+q.Encode(), nil))
	loc, _ := url.Parse(rec.Header().Get("Location"))
	return loc
}

func TestSignInCreatesUserAndHandsOffToken(t *testing.T) {
	a, store := newTestAuth(t, true)

	loc := signIn(t, a, "good-code")
	if loc.Path != "/auth/callback" {
		t.Fatalf("redirected to %s", loc)
	}

	// The one-time code gives the JWT once.
	exchange := func() *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		a.Exchange(rec, httptest.NewRequest("POST", "/api/v1/auth/exchange", strings.NewReader(`{"code":"`+loc.Query().Get("code")+`"}`)))
		return rec
	}
	rec := exchange()
	var resp ExchangeResponse
	if err := json.NewDecoder(rec.Body).Decode(&resp); err != nil || resp.Token == "" {
		t.Fatalf("exchange: %d %v", rec.Code, err)
	}
	if again := exchange(); again.Code != http.StatusUnauthorized {
		t.Fatalf("second exchange = %d, want 401", again.Code)
	}

	sess, err := a.parseToken(resp.Token)
	if err != nil {
		t.Fatal(err)
	}
	u, _, _ := store.Get(context.Background(), sess.userID)
	if u.DisplayName != "Eddy Rider" {
		t.Fatalf("user = %+v", u)
	}

	// Strava tokens are stored encrypted, and decrypt back.
	ident := store.identities["strava/42"]
	if strings.Contains(string(ident.AccessToken), "strava-access") {
		t.Fatal("access token stored in clear")
	}
	if plain, err := a.sealer.open(ident.RefreshToken); err != nil || plain != "strava-refresh" {
		t.Fatalf("refresh token = %q, %v", plain, err)
	}
}

func TestReturningRiderKeepsAccount(t *testing.T) {
	a, store := newTestAuth(t, true)
	signIn(t, a, "good-code")
	signIn(t, a, "good-code")
	if len(store.users) != 1 {
		t.Fatalf("%d users, want 1", len(store.users))
	}
}

func TestSignupsClosed(t *testing.T) {
	a, store := newTestAuth(t, false)
	if loc := signIn(t, a, "good-code"); loc.Query().Get("error") != "signups-closed" {
		t.Fatalf("redirected to %s", loc)
	}
	if len(store.users) != 0 {
		t.Fatal("user created with sign-ups closed")
	}

	// An existing rider can still sign in.
	_, _ = store.Create(context.Background(), users.User{DisplayName: "Eddy"}, users.Identity{Provider: "strava", Subject: "42"})
	if loc := signIn(t, a, "good-code"); loc.Path != "/auth/callback" {
		t.Fatalf("existing rider redirected to %s", loc)
	}
}

func TestCallbackFailures(t *testing.T) {
	a, _ := newTestAuth(t, true)

	if loc := signIn(t, a, "bad-code"); loc.Query().Get("error") != "failed" {
		t.Fatalf("bad code redirected to %s", loc)
	}

	rec := httptest.NewRecorder()
	a.StravaCallback(rec, httptest.NewRequest("GET", "/api/v1/auth/strava/callback?state=forged&code=good-code", nil))
	if loc, _ := url.Parse(rec.Header().Get("Location")); loc.Query().Get("error") != "expired" {
		t.Fatalf("forged state redirected to %s", loc)
	}
}

func TestMiddleware(t *testing.T) {
	a, _ := newTestAuth(t, true)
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
	a, _ := newTestAuth(t, true)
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

// passwordEnv routes the password endpoints like the router does, with one account
// holding a known default password (as the default admin will).
func passwordEnv(t *testing.T) (*Auth, *memStore, http.Handler, users.User) {
	t.Helper()
	a, store := newTestAuth(t, true)
	hash, _ := bcrypt.GenerateFromPassword([]byte("admin"), bcrypt.MinCost)
	name := "admin"
	u := users.User{ID: uuid.New(), DisplayName: "Admin", Username: &name, HasPassword: true, MustChangePassword: true}
	store.users[u.ID] = u
	store.passwords[u.ID] = hash

	r := chi.NewRouter()
	r.Post("/api/v1/auth/password/login", a.PasswordLogin)
	r.Group(func(r chi.Router) {
		r.Use(a.Middleware)
		r.Get("/api/v1/user/me", func(http.ResponseWriter, *http.Request) {})
		r.Get("/api/v1/rides", func(http.ResponseWriter, *http.Request) {})
		r.Put("/api/v1/user/password", a.ChangePassword)
	})
	return a, store, r, u
}

func call(h http.Handler, method, path, token, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestDefaultPasswordMustChangeFirst(t *testing.T) {
	_, store, h, u := passwordEnv(t)

	// Wrong password and unknown user get the same answer.
	for _, body := range []string{`{"username":"admin","password":"nope"}`, `{"username":"nobody","password":"admin"}`} {
		if rec := call(h, "POST", "/api/v1/auth/password/login", "", body); rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s = %d, want 401", body, rec.Code)
		}
	}

	rec := call(h, "POST", "/api/v1/auth/password/login", "", `{"username":"ADMIN","password":"admin"}`)
	var login TokenResponse
	if err := json.NewDecoder(rec.Body).Decode(&login); err != nil || !login.MustChangePassword {
		t.Fatalf("login = %d %+v %v", rec.Code, login, err)
	}

	// Until the password changes, only /user/me, the change itself and sign-out work.
	if rec := call(h, "GET", "/api/v1/rides", login.Token, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("other route with default password = %d, want 403", rec.Code)
	}
	if rec := call(h, "GET", "/api/v1/user/me", login.Token, ""); rec.Code != http.StatusOK {
		t.Fatalf("me = %d", rec.Code)
	}

	for _, body := range []string{
		`{"current":"wrong","new":"a-long-enough-password"}`, // wrong current password
		`{"current":"admin","new":"short"}`,                  // too short
	} {
		if rec := call(h, "PUT", "/api/v1/user/password", login.Token, body); rec.Code < 400 {
			t.Fatalf("%s accepted", body)
		}
	}

	rec = call(h, "PUT", "/api/v1/user/password", login.Token, `{"current":"admin","new":"a-long-enough-password"}`)
	var changed TokenResponse
	if err := json.NewDecoder(rec.Body).Decode(&changed); err != nil || changed.Token == "" || changed.MustChangePassword {
		t.Fatalf("change = %d %+v %v", rec.Code, changed, err)
	}
	if rec := call(h, "GET", "/api/v1/rides", changed.Token, ""); rec.Code != http.StatusOK {
		t.Fatalf("other route after change = %d", rec.Code)
	}
	if rec := call(h, "GET", "/api/v1/user/me", login.Token, ""); rec.Code != http.StatusUnauthorized {
		t.Fatalf("default-password session after change = %d, want 401", rec.Code)
	}
	if store.users[u.ID].MustChangePassword {
		t.Fatal("flag not lifted")
	}
	if rec := call(h, "POST", "/api/v1/auth/password/login", "", `{"username":"admin","password":"admin"}`); rec.Code != http.StatusUnauthorized {
		t.Fatalf("old password = %d", rec.Code)
	}
	if rec := call(h, "POST", "/api/v1/auth/password/login", "", `{"username":"admin","password":"a-long-enough-password"}`); rec.Code != http.StatusOK {
		t.Fatalf("new password = %d", rec.Code)
	}
}
