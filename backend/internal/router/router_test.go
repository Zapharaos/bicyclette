package router

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Zapharaos/bicyclette/backend/internal/admin"
	"github.com/Zapharaos/bicyclette/backend/internal/auth"
	"github.com/Zapharaos/bicyclette/backend/internal/dbtest"
	"github.com/Zapharaos/bicyclette/backend/internal/users"
	"github.com/google/uuid"
	"github.com/spf13/viper"
	"golang.org/x/crypto/bcrypt"
)

func TestHealth(t *testing.T) {
	for want, dbErr := range map[int]error{http.StatusOK: nil, http.StatusServiceUnavailable: errors.New("connection refused")} {
		rec := httptest.NewRecorder()
		New(func(context.Context) error { return dbErr }, nil, nil, nil, nil, nil, nil).Router.ServeHTTP(rec, httptest.NewRequest("GET", "/api/v1/health", nil))
		if rec.Code != want {
			t.Fatalf("status = %d, want %d", rec.Code, want)
		}
	}
}

// Sign-in is limited per client: the 31st call in a minute from one address is refused, another address still gets through.
func TestAuthRateLimitPerClient(t *testing.T) {
	h := New(nil, nil, nil, nil, nil, nil, nil).Router
	call := func(addr string) int {
		req := httptest.NewRequest("GET", "/api/v1/auth/config", nil)
		req.RemoteAddr = addr
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec.Code
	}
	for i := 0; i < 30; i++ {
		if code := call("203.0.113.7:1234"); code == http.StatusTooManyRequests {
			t.Fatalf("call %d refused too early", i+1)
		}
	}
	if code := call("203.0.113.7:5678"); code != http.StatusTooManyRequests {
		t.Fatalf("31st call: status = %d, want 429", code)
	}
	if code := call("198.51.100.9:1234"); code == http.StatusTooManyRequests {
		t.Fatal("another client was refused")
	}
}

// An admin cannot reach the SSO settings (they decide who is superadmin), and a password
// change signs out the rider's other sessions. Real SQL.
func TestAdminLimitsAndPasswordChange(t *testing.T) {
	db := dbtest.Open(t)
	t.Cleanup(viper.Reset)
	viper.Set("auth.jwt_signing_key", "test-signing-key-test-signing-key")
	viper.Set("auth.token_encryption_key", "test-token-encryption-key-test-token-key")
	viper.Set("auth.jwt_ttl", "1h")
	store, adm := users.NewPostgres(db), admin.NewStore(db)
	a, err := auth.New(store, adm)
	if err != nil {
		t.Fatal(err)
	}
	h := New(db.PingContext, a, store, adm, nil, nil, nil).Router

	id, name := dbtest.User(t, db, "Ana"), "ana-"+uuid.NewString()[:8]
	hash, _ := bcrypt.GenerateFromPassword([]byte("first-password"), bcrypt.MinCost)
	if _, err := db.Exec(`UPDATE users SET username = $2, password_hash = $3 WHERE id = $1`, id, name, string(hash)); err != nil {
		t.Fatal(err)
	}
	role := func(role string) {
		if _, err := db.Exec(`DELETE FROM user_roles WHERE user_id = $1`, id); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(`INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE name = $2`, id, role); err != nil {
			t.Fatal(err)
		}
	}
	call := func(method, path, token, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "/api/v1"+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}
	signIn := func() string {
		var out auth.ExchangeResponse
		rec := call("POST", "/auth/password/login", "", `{"username":"`+name+`","password":"first-password"}`)
		if err := json.NewDecoder(rec.Body).Decode(&out); err != nil {
			t.Fatalf("sign-in = %d %v", rec.Code, err)
		}
		return out.Token
	}
	this, other := signIn(), signIn()
	want := func(method, path, token, body string, code int) {
		t.Helper()
		if rec := call(method, path, token, body); rec.Code != code {
			t.Fatalf("%s %s = %d, want %d", method, path, rec.Code, code)
		}
	}

	role("admin")
	want("GET", "/admin/settings/sign-in", this, "", http.StatusOK)
	want("GET", "/admin/settings/sso", this, "", http.StatusForbidden)
	want("PUT", "/admin/settings/sso", this, `{}`, http.StatusForbidden)
	want("GET", "/admin/settings/strava", this, "", http.StatusForbidden)
	want("PUT", "/admin/settings/strava", this, `{"clientId":"mine","clientSecret":"mine","redirectUrl":"https://elsewhere.test"}`, http.StatusForbidden)
	role("superadmin")
	want("GET", "/admin/settings/sso", this, "", http.StatusOK)
	want("GET", "/admin/settings/strava", this, "", http.StatusOK)

	want("PUT", "/user/password", this, `{"current":"wrong","new":"second-password"}`, http.StatusForbidden)
	want("GET", "/user/me", other, "", http.StatusOK)
	want("PUT", "/user/password", this, `{"current":"first-password","new":"second-password"}`, http.StatusNoContent)
	want("GET", "/user/me", other, "", http.StatusUnauthorized)
	want("GET", "/user/me", this, "", http.StatusOK)
}

// With only some admin rights, a rider cannot take the others; blocking shuts a rider out at once. Real SQL.
func TestPartialAdminAndBlock(t *testing.T) {
	db := dbtest.Open(t)
	t.Cleanup(viper.Reset)
	viper.Set("auth.jwt_signing_key", "test-signing-key-test-signing-key")
	viper.Set("auth.token_encryption_key", "test-token-encryption-key-test-token-key")
	viper.Set("auth.jwt_ttl", "1h")
	store, adm, ctx := users.NewPostgres(db), admin.NewStore(db), context.Background()
	a, err := auth.New(store, adm)
	if err != nil {
		t.Fatal(err)
	}
	h := New(db.PingContext, a, store, adm, nil, nil, nil).Router
	suffix := uuid.NewString()[:8]
	role := func(name string, permissions ...string) uuid.UUID {
		id, err := adm.SaveRole(ctx, uuid.Nil, name+suffix, permissions)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = adm.DeleteRole(ctx, id) })
		return id
	}
	hash, _ := bcrypt.GenerateFromPassword([]byte("a-password"), bcrypt.MinCost)
	signIn := func(username string) (string, int) {
		var out auth.ExchangeResponse
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest("POST", "/api/v1/auth/password/login", strings.NewReader(`{"username":"`+username+`","password":"a-password"}`)))
		_ = json.NewDecoder(rec.Body).Decode(&out)
		return out.Token, rec.Code
	}
	rider := func(name string, roles ...string) (id uuid.UUID, username, token string) {
		id, username = dbtest.User(t, db, name), name+suffix
		db.MustExec(`UPDATE users SET username = $2, password_hash = $3 WHERE id = $1`, id, username, string(hash))
		if err := adm.SetUserRoles(ctx, id, roles); err != nil {
			t.Fatal(err)
		}
		token, _ = signIn(username)
		return id, username, token
	}
	want := func(method, path, token, body string, code int) {
		t.Helper()
		req := httptest.NewRequest(method, "/api/v1"+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != code {
			t.Fatalf("%s %s %s = %d, want %d", method, path, body, rec.Code, code)
		}
	}

	role("granter", "admin.users.roles.update")
	editor, blocker := role("editor", "admin.roles.update"), role("blocker", "admin.users.block")
	strong := role("strong", "admin.settings.update")
	ana, anaName, anaToken := rider("ana")
	gus, _, gusToken := rider("gus", "granter"+suffix)
	_, _, edToken := rider("ed", "editor"+suffix)
	_, _, bobToken := rider("bob", "blocker"+suffix)
	root, _, rootToken := rider("root", "superadmin")

	// Granting: only roles whose rights you have, to yourself or to others.
	for _, r := range []string{"admin", "superadmin", "strong" + suffix} {
		want("PUT", "/admin/users/"+gus.String()+"/roles", gusToken, `{"roles":["granter`+suffix+`","`+r+`"]}`, http.StatusForbidden)
	}
	want("PUT", "/admin/users/"+root.String()+"/roles", gusToken, `{"roles":[]}`, http.StatusForbidden)
	want("PUT", "/admin/users/"+ana.String()+"/roles", gusToken, `{"roles":["granter`+suffix+`"]}`, http.StatusNoContent)
	want("PUT", "/admin/users/"+ana.String()+"/roles", gusToken, `{"roles":[]}`, http.StatusNoContent)

	// Editing roles: same rule for what they give now and would give.
	want("PUT", "/admin/roles/"+editor.String(), edToken, `{"name":"editor`+suffix+`","permissions":["admin.roles.update","admin.settings.update"]}`, http.StatusForbidden)
	want("POST", "/admin/roles", edToken, `{"name":"mine`+suffix+`","permissions":["admin.settings.update"]}`, http.StatusForbidden)
	want("PUT", "/admin/roles/"+strong.String(), edToken, `{"name":"weak`+suffix+`","permissions":[]}`, http.StatusForbidden)
	want("DELETE", "/admin/roles/"+strong.String(), edToken, "", http.StatusForbidden)
	want("PUT", "/admin/roles/"+editor.String(), edToken, `{"name":"editor`+suffix+`","permissions":["admin.roles.update"]}`, http.StatusOK)
	want("PUT", "/admin/roles/"+blocker.String(), rootToken, `{"name":"blocker`+suffix+`","permissions":["admin.users.block"]}`, http.StatusOK)

	// Blocking.
	blocked := func(id uuid.UUID) string { return "/admin/users/" + id.String() + "/blocked" }
	want("PUT", blocked(ana), gusToken, `{"blocked":true}`, http.StatusForbidden)
	want("PUT", blocked(root), bobToken, `{"blocked":true}`, http.StatusForbidden)
	want("PUT", blocked(root), rootToken, `{"blocked":true}`, http.StatusConflict)
	want("PUT", blocked(uuid.New()), bobToken, `{"blocked":true}`, http.StatusNotFound)
	want("GET", "/user/me", anaToken, "", http.StatusOK)
	want("PUT", blocked(ana), bobToken, `{"blocked":true}`, http.StatusNoContent)
	want("GET", "/user/me", anaToken, "", http.StatusUnauthorized)
	if _, code := signIn(anaName); code != http.StatusForbidden {
		t.Fatalf("blocked sign-in = %d, want 403", code)
	}
	want("PUT", blocked(ana), bobToken, `{"blocked":false}`, http.StatusNoContent)
	want("GET", "/user/me", anaToken, "", http.StatusUnauthorized) // the old session stays closed
	if _, code := signIn(anaName); code != http.StatusOK {
		t.Fatalf("unblocked sign-in = %d, want 200", code)
	}
}
