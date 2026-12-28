package handlers

import (
	"strings"
	"testing"

	"github.com/Zapharaos/bicyclette/backend/internal/users"
)

func TestValidProfile(t *testing.T) {
	for _, c := range []struct {
		p  users.Profile
		ok bool
	}{
		{users.Profile{Username: " ana_b ", FirstName: " Ana ", AvatarURL: ""}, true},
		{users.Profile{AvatarURL: "https://x/a.png"}, false},
		{users.Profile{AvatarURL: "data:image/jpeg;base64,/9j/4AAQSkZJRg=="}, true},
		{users.Profile{AvatarURL: "data:image/png;base64,iVBORw0KGgo="}, true},
		{users.Profile{AvatarURL: "data:image/webp;base64,UklGRgAAAABXRUJQVlA4IA=="}, true},
		{users.Profile{AvatarURL: "data:image/png;base64,/9j/4AAQSkZJRg=="}, false}, // a JPEG
		{users.Profile{AvatarURL: "data:image/jpeg;base64,PGh0bWw+"}, false},        // <html>
		{users.Profile{AvatarURL: "data:image/jpeg;base64,???"}, false},
		{users.Profile{Username: "a b"}, false},
		{users.Profile{Username: "ab"}, false},
		{users.Profile{AvatarURL: "javascript:alert(1)"}, false},
		{users.Profile{AvatarURL: "data:image/svg+xml;base64,AAA"}, false},
		{users.Profile{AvatarURL: "data:image/jpeg;base64,/9j/" + strings.Repeat("AAAA", users.MaxAvatarURL/4)}, false},
		{users.Profile{FirstName: strings.Repeat("é", 101)}, false},
	} {
		if got := validProfile(&c.p); got != c.ok {
			t.Errorf("%+v: got %v", c.p, got)
		}
	}
	p := users.Profile{Username: " ana ", FirstName: " Ana "}
	validProfile(&p)
	if p.Username != "ana" || p.FirstName != "Ana" {
		t.Errorf("not trimmed: %+v", p)
	}
}
