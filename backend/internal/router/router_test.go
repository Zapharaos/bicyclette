package router

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestHealth(t *testing.T) {
	rec := httptest.NewRecorder()
	New(nil, nil, nil, nil, nil, nil).Router.ServeHTTP(rec, httptest.NewRequest("GET", "/api/v1/health", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
}

// Sign-in is limited per client: the 31st call in a minute from one address is refused, another address still gets through.
func TestAuthRateLimitPerClient(t *testing.T) {
	h := New(nil, nil, nil, nil, nil, nil).Router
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
