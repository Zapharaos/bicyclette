package app

import (
	"reflect"
	"strings"
	"testing"

	"github.com/spf13/viper"
)

func TestInsecureProductionSettings(t *testing.T) {
	strong := map[string]any{
		"auth.jwt_signing_key":      strings.Repeat("k", 40),
		"auth.token_encryption_key": "a-real-token-encryption-key-of-48-characters-xx",
		"auth.strava.client_id":     "123",
		"auth.strava.client_secret": "secret",
		"postgres.password":         strings.Repeat("p", 12),
	}
	cases := []struct {
		name     string
		override map[string]any
		want     []string
	}{
		{name: "strong values", want: nil},
		{name: "dev placeholders", override: map[string]any{
			"auth.jwt_signing_key": devDefaults["auth.jwt_signing_key"], "auth.token_encryption_key": devDefaults["auth.token_encryption_key"],
		}, want: []string{"auth.jwt_signing_key", "auth.token_encryption_key"}},
		{name: "no Strava nor OIDC: the default admin signs in", override: map[string]any{"auth.strava.client_secret": ""}, want: nil},
		{name: "OIDC only", override: map[string]any{"auth.strava.client_secret": "", "auth.oidc.enabled": true,
			"auth.oidc.issuer_url": "https://auth.example.test", "auth.oidc.client_id": "bicyclette"}, want: nil},
		{name: "short values", override: map[string]any{"auth.jwt_signing_key": "short", "postgres.password": "postgres"},
			want: []string{"auth.jwt_signing_key", "postgres.password"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			viper.Reset()
			t.Cleanup(viper.Reset)
			for k, v := range strong {
				viper.Set(k, v)
			}
			for k, v := range tc.override {
				viper.Set(k, v)
			}
			if got := insecureProductionSettings(); !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("got %v, want %v", got, tc.want)
			}
		})
	}
}
