package auth

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/Zapharaos/bicyclette/backend/internal/users"
	"github.com/google/uuid"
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

// stravaConfig is the OAuth2 client for the Strava app in effect (configuration or admin panel).
func stravaConfig(s StravaSettings) *oauth2.Config {
	return &oauth2.Config{
		ClientID:     s.ClientID,
		ClientSecret: s.ClientSecret,
		RedirectURL:  s.RedirectURL,
		// Strava wants one comma-separated scope value.
		Scopes: []string{viper.GetString("auth.strava.scope")},
		Endpoint: oauth2.Endpoint{
			AuthURL:   viper.GetString("auth.strava.auth_url"),
			TokenURL:  viper.GetString("auth.strava.token_url"),
			AuthStyle: oauth2.AuthStyleInParams,
		},
	}
}

func (a *Auth) stravaAccount(ctx context.Context, s StravaSettings, code, scope string) (externalAccount, error) {
	tok, err := stravaConfig(s).Exchange(ctx, code)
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

// ErrStravaNotLinked: the rider has no Strava account linked, or it holds no tokens.
var ErrStravaNotLinked = errors.New("strava not linked")

// StravaToken answers a valid Strava access token for the rider, refreshing (and storing)
// it when it has expired.
func (a *Auth) StravaToken(ctx context.Context, userID uuid.UUID) (string, error) {
	id, found, err := a.users.Identity(ctx, userID, providerStrava)
	if err != nil {
		return "", err
	}
	if !found || id.AccessToken == nil || id.RefreshToken == nil {
		return "", ErrStravaNotLinked
	}
	tok := &oauth2.Token{}
	if tok.AccessToken, err = a.sealer.open(id.AccessToken); err != nil {
		return "", err
	}
	if tok.RefreshToken, err = a.sealer.open(id.RefreshToken); err != nil {
		return "", err
	}
	if id.TokenExpiresAt != nil {
		tok.Expiry = *id.TokenExpiresAt
	}
	if tok.Valid() {
		return tok.AccessToken, nil
	}
	settings, err := a.current(ctx)
	if err != nil {
		return "", err
	}
	fresh, err := stravaConfig(settings.Strava).TokenSource(ctx, tok).Token()
	if err != nil {
		return "", fmt.Errorf("refresh: %w", err)
	}
	if id.AccessToken, err = a.sealer.seal(fresh.AccessToken); err != nil {
		return "", err
	}
	if id.RefreshToken, err = a.sealer.seal(fresh.RefreshToken); err != nil {
		return "", err
	}
	id.TokenExpiresAt = &fresh.Expiry
	if err := a.users.RecordLogin(ctx, users.User{ID: userID}, id); err != nil {
		return "", err
	}
	return fresh.AccessToken, nil
}
