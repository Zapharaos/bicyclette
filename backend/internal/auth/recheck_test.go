package auth

import (
	"context"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"

	"github.com/Zapharaos/bicyclette/backend/internal/users"
	"github.com/go-chi/chi/v5/middleware"
)

func (e *testEnv) recheck(t *testing.T) error {
	t.Helper()
	return e.a.recheckNow(context.Background(), e.store.identities["oidc/ldap-ana"])
}

// open tells whether the session still works.
func (e *testEnv) open(token string) bool {
	return call(e.a.Middleware(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {})), "GET", "/", token, "").Code == http.StatusOK
}

func TestSSOSessionEndsWhenTheProviderWithdraws(t *testing.T) {
	offline := map[string]any{"auth.oidc.scopes": []string{"offline_access"}, "auth.oidc.session_ttl": "10m",
		"auth.oidc.roles_claim": "groups", "auth.oidc.allowed_roles": []string{"riders"}, "auth.oidc.admin_roles": []string{"ops"}}
	start := func(t *testing.T) (*testEnv, string, session) {
		e := newTestAuth(t, offline)
		e.a.store = memSettings{}
		e.oidc.claims["groups"] = []any{"riders", "ops"}
		token, sess := e.token(t, e.signIn(t, providerOIDC, ""))
		if left := time.Until(sess.expiresAt); left < 50*time.Minute {
			t.Fatalf("session of a rider we can check again lasts %v", left)
		}
		if strings.Contains(string(e.store.identities["oidc/ldap-ana"].RefreshToken), "refresh-") {
			t.Fatal("refresh token stored in clear")
		}
		time.Sleep(1100 * time.Millisecond) // JWT times are whole seconds
		return e, token, sess
	}

	t.Run("still welcome, then removed", func(t *testing.T) {
		e, token, sess := start(t)
		other, _ := e.a.issueToken(sess.userID, time.Hour, false) // signed in with a password
		for range 2 {                                             // twice: the new refresh token was kept
			if err := e.recheck(t); err != nil || !e.open(token) {
				t.Fatalf("still welcome: %v, open %v", err, e.open(token))
			}
		}
		e.oidc.withdrawn = true
		if err := e.recheck(t); err != nil || e.open(token) {
			t.Fatalf("removed: %v, open %v", err, e.open(token))
		}
		if !e.open(other) {
			t.Fatal("the password session ended too")
		}
	})
	t.Run("loses the allowed role", func(t *testing.T) {
		e, token, _ := start(t)
		e.oidc.claims["groups"] = []any{"ops"}
		if err := e.recheck(t); err != nil || e.open(token) {
			t.Fatalf("%v, open %v", err, e.open(token))
		}
	})
	t.Run("loses the admin role", func(t *testing.T) {
		e, token, sess := start(t)
		e.oidc.claims["groups"] = []any{"riders"}
		if err := e.recheck(t); err != nil || !e.open(token) {
			t.Fatalf("%v, open %v", err, e.open(token))
		}
		if roles := e.a.store.(memSettings)["roles:"+sess.userID.String()]; roles != "superadmin=" {
			t.Fatalf("roles = %q", roles)
		}
	})
	t.Run("provider down", func(t *testing.T) {
		e, token, _ := start(t)
		e.oidc.srv.Close()
		if err := e.recheck(t); err == nil || !e.open(token) {
			t.Fatalf("%v, open %v", err, e.open(token))
		}
	})
}

// Without offline_access nothing tells us about a removal: the session is shorter.
func TestSSOSessionIsShorterWithoutOfflineAccess(t *testing.T) {
	e := newTestAuth(t, map[string]any{"auth.oidc.session_ttl": "10m"})
	_, sess := e.token(t, e.signIn(t, providerOIDC, ""))
	if left := time.Until(sess.expiresAt); left > 10*time.Minute || e.store.identities["oidc/ldap-ana"].RefreshToken != nil {
		t.Fatalf("session lasts %v", left)
	}
	if _, sess := e.token(t, e.signIn(t, providerStrava, "good-code")); time.Until(sess.expiresAt) < 50*time.Minute {
		t.Fatal("the Strava session is shorter too")
	}
}

func TestMissingRolesClaim(t *testing.T) {
	e := newTestAuth(t, map[string]any{"auth.oidc.roles_claim": "groups", "auth.oidc.admin_roles": []string{"ops"}})
	store := memSettings{}
	e.a.store = store
	e.oidc.userinfo = map[string]any{"sub": "ldap-ana"}
	_, sess := e.token(t, e.signIn(t, providerOIDC, "")) // nothing to lose: some providers leave an empty claim out

	key := "roles:" + sess.userID.String()
	store["held"], store[key] = "yes", "superadmin"
	if loc := e.signIn(t, providerOIDC, ""); loc.Query().Get("error") != "roles-missing" || store[key] != "superadmin" {
		t.Fatalf("redirected to %s, roles %q", loc, store[key])
	}
	e.oidc.claims["groups"] = []any{} // sent, and empty: the role really goes
	e.token(t, e.signIn(t, providerOIDC, ""))
	if store[key] != "superadmin=" {
		t.Fatalf("roles = %q", store[key])
	}
}

func TestPasswordAttemptsPerAccount(t *testing.T) {
	e := newTestAuth(t, nil)
	name := "ana"
	u := users.User{ID: uuid.New(), Username: &name}
	e.store.users[u.ID] = u
	e.store.passwords[u.ID], _ = bcrypt.GenerateFromPassword([]byte("right"), bcrypt.MinCost)
	h := middleware.ClientIPFromRemoteAddr(http.HandlerFunc(e.a.PasswordLogin))
	try := func(ip, username, password string) int {
		req := httptest.NewRequest("POST", "/", strings.NewReader(`{"username":"`+username+`","password":"`+password+`"}`))
		req.RemoteAddr = ip + ":1"
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec.Code
	}

	// One address, however stubborn, only shuts itself out.
	for i := range 150 {
		want := http.StatusUnauthorized
		if i >= 10 {
			want = http.StatusTooManyRequests
		}
		if code := try("203.0.113.1", []string{"ana", "ANA"}[i%2], "wrong"); code != want {
			t.Fatalf("attempt %d = %d, want %d", i+1, code, want)
		}
	}
	if code := try("198.51.100.1", "ana", "right"); code != http.StatusNoContent {
		t.Fatalf("the owner elsewhere = %d", code)
	}
	// Many addresses together reach the limit of the account, and of no other.
	refused := 0
	for i := range 120 {
		if try(fmt.Sprintf("192.0.2.%d", i+1), "ana", "wrong") == http.StatusTooManyRequests {
			refused++
		}
	}
	if refused != 120-(100-10-1) {
		t.Fatalf("%d of 120 refused", refused)
	}
	if code := try("192.0.2.1", "bob", "wrong"); code != http.StatusUnauthorized {
		t.Fatalf("another account = %d", code)
	}
}

func TestProviderPictureIsCopied(t *testing.T) {
	jpeg, _ := base64.StdEncoding.DecodeString("/9j/4AAQSkZJRg==")
	hits := 0
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		switch r.URL.Path {
		case "/a.jpg":
			_, _ = w.Write(jpeg)
		case "/big.jpg":
			_, _ = w.Write(append(jpeg, make([]byte, users.MaxAvatarURL)...))
		default:
			_, _ = w.Write([]byte("<html>"))
		}
	}))
	defer srv.Close()

	// The real client refuses this server: it is not on a public address.
	if got := fetchPicture(context.Background(), srv.URL+"/a.jpg"); got != "" || hits != 0 {
		t.Fatalf("reached a private address: %q, %d hits", got, hits)
	}
	old := pictureClient
	defer func() { pictureClient = old }()
	pictureClient = srv.Client()
	for path, want := range map[string]string{"/a.jpg": "data:image/jpeg;base64,/9j/4AAQSkZJRg==", "/big.jpg": "", "/page": ""} {
		if got := fetchPicture(context.Background(), srv.URL+path); got != want {
			t.Errorf("%s = %.60q, want %q", path, got, want)
		}
	}

	e := newTestAuth(t, nil)
	e.oidc.claims["picture"] = srv.URL + "/a.jpg"
	_, sess := e.token(t, e.signIn(t, providerOIDC, ""))
	if got := e.store.users[sess.userID].AvatarURL; !strings.HasPrefix(got, "data:image/jpeg") {
		t.Fatalf("stored picture = %q", got)
	}
}

func TestPublicAddr(t *testing.T) {
	for addr, want := range map[string]bool{"93.184.216.34": true, "2606:4700::1111": true, "127.0.0.1": false, "10.0.0.1": false, "192.168.1.1": false,
		"169.254.169.254": false, "100.100.1.1": false, "::1": false, "fd00::1": false, "::ffff:10.0.0.1": false, "0.0.0.0": false} {
		if got := publicAddr(netip.MustParseAddr(addr)); got != want {
			t.Errorf("%s = %v", addr, got)
		}
	}
}
