package auth

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	"github.com/Zapharaos/bicyclette/backend/internal/users"
	"github.com/spf13/viper"
	"golang.org/x/oauth2"
)

// Strava signs in with plain OAuth2 (no OpenID Connect): the token response
// itself says which athlete signed in. Strava gives no email.

type athlete struct {
	ID        int64  `json:"id"`
	Firstname string `json:"firstname"`
	Lastname  string `json:"lastname"`
	Profile   string `json:"profile"` // avatar URL
}

func newStravaConfig() *oauth2.Config {
	return &oauth2.Config{
		ClientID:     viper.GetString("auth.strava.client_id"),
		ClientSecret: viper.GetString("auth.strava.client_secret"),
		RedirectURL:  viper.GetString("auth.strava.redirect_url"),
		// Strava wants one comma-separated scope value.
		Scopes: []string{viper.GetString("auth.strava.scope")},
		Endpoint: oauth2.Endpoint{
			AuthURL:   viper.GetString("auth.strava.auth_url"),
			TokenURL:  viper.GetString("auth.strava.token_url"),
			AuthStyle: oauth2.AuthStyleInParams,
		},
	}
}

func (a *Auth) stravaAccount(ctx context.Context, code, scope string) (externalAccount, error) {
	tok, err := a.strava.Exchange(ctx, code)
	if err != nil {
		return externalAccount{}, fmt.Errorf("code exchange: %w", err)
	}
	raw, err := json.Marshal(tok.Extra("athlete"))
	if err != nil {
		return externalAccount{}, err
	}
	var ath athlete
	if err := json.Unmarshal(raw, &ath); err != nil || ath.ID == 0 {
		return externalAccount{}, fmt.Errorf("no athlete in token response")
	}

	access, err := a.sealer.seal(tok.AccessToken)
	if err != nil {
		return externalAccount{}, err
	}
	refresh, err := a.sealer.seal(tok.RefreshToken)
	if err != nil {
		return externalAccount{}, err
	}
	expiry := tok.Expiry
	return externalAccount{
		identity: users.Identity{
			Provider:       providerStrava,
			Subject:        strconv.FormatInt(ath.ID, 10),
			AccessToken:    access,
			RefreshToken:   refresh,
			TokenExpiresAt: &expiry,
			Scope:          scope,
		},
		profile: users.User{DisplayName: strings.TrimSpace(ath.Firstname + " " + ath.Lastname), AvatarURL: ath.Profile},
	}, nil
}
