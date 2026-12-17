package auth

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/spf13/viper"
	"golang.org/x/oauth2"
)

// Strava signs in with plain OAuth2 (no OpenID Connect): the token response
// itself says which athlete signed in.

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

func stravaExchange(ctx context.Context, cfg *oauth2.Config, code string) (athlete, *oauth2.Token, error) {
	tok, err := cfg.Exchange(ctx, code)
	if err != nil {
		return athlete{}, nil, fmt.Errorf("code exchange: %w", err)
	}
	raw, err := json.Marshal(tok.Extra("athlete"))
	if err != nil {
		return athlete{}, nil, err
	}
	var a athlete
	if err := json.Unmarshal(raw, &a); err != nil || a.ID == 0 {
		return athlete{}, nil, errors.New("no athlete in token response")
	}
	return a, tok, nil
}
