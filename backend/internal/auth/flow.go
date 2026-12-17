package auth

import (
	"crypto/rand"
	"encoding/base64"
	"sync"
	"time"
)

// onceStore holds short-lived, single-use values: the CSRF state of a login in
// progress, and the one-time code that hands the JWT to the frontend.
// shortcut: in-process, so a restart drops logins in progress and several backend replicas would not share it; move to Redis (purch kvstore) before running more than one.
type onceStore struct {
	mu sync.Mutex
	m  map[string]onceEntry
}

type onceEntry struct {
	value   string
	expires time.Time
}

func newOnceStore() *onceStore {
	return &onceStore{m: map[string]onceEntry{}}
}

func (s *onceStore) put(key, value string, ttl time.Duration) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	for k, e := range s.m { // drop abandoned entries so the map cannot grow forever
		if now.After(e.expires) {
			delete(s.m, k)
		}
	}
	s.m[key] = onceEntry{value: value, expires: now.Add(ttl)}
}

// pop returns the value and deletes it: each key works once.
func (s *onceStore) pop(key string) (string, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	e, ok := s.m[key]
	delete(s.m, key)
	if !ok || time.Now().After(e.expires) {
		return "", false
	}
	return e.value, true
}

// randomToken returns a URL-safe, cryptographically random token.
func randomToken() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}
