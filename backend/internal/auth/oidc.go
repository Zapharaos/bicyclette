package auth

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"

	"github.com/Zapharaos/bicyclette/backend/internal/users"
	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"
)

// oidcClient talks to the configured OpenID Connect provider (Authorization Code + PKCE).
type oidcClient struct {
	mu        sync.Mutex
	providers map[string]*oidc.Provider // by issuer, discovered once
}

func (c *oidcClient) setup(ctx context.Context, s OIDCSettings) (*oidc.Provider, *oauth2.Config, error) {
	if !s.usable() {
		return nil, nil, errors.New("OIDC is not configured")
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	provider := c.providers[s.IssuerURL]
	if provider == nil {
		// Discovery must outlive the request: the provider keeps the context to refresh its keys.
		var err error
		if provider, err = oidc.NewProvider(context.WithoutCancel(ctx), s.IssuerURL); err != nil {
			return nil, nil, err
		}
		if c.providers == nil {
			c.providers = map[string]*oidc.Provider{}
		}
		c.providers[s.IssuerURL] = provider
	}
	scopes := []string{oidc.ScopeOpenID, "email", "profile"}
	for _, scope := range s.Scopes {
		if scope = strings.TrimSpace(scope); scope != "" && !slices.Contains(scopes, scope) {
			scopes = append(scopes, scope)
		}
	}
	return provider, &oauth2.Config{
		ClientID:     s.ClientID,
		ClientSecret: s.ClientSecret,
		RedirectURL:  s.RedirectURL,
		Endpoint:     provider.Endpoint(),
		Scopes:       scopes,
	}, nil
}

func (c *oidcClient) authURL(ctx context.Context, s OIDCSettings, state, nonce, verifier string) (string, error) {
	_, cfg, err := c.setup(ctx, s)
	if err != nil {
		return "", err
	}
	return cfg.AuthCodeURL(state, oidc.Nonce(nonce), oauth2.S256ChallengeOption(verifier)), nil
}

// account exchanges the code, verifies the ID token and reads who signed in.
func (c *oidcClient) account(ctx context.Context, s OIDCSettings, code string, fs flowState) (externalAccount, error) {
	provider, cfg, err := c.setup(ctx, s)
	if err != nil {
		return externalAccount{}, reasonError("provider-unavailable")
	}
	tok, err := cfg.Exchange(ctx, code, oauth2.VerifierOption(fs.Verifier))
	if err != nil {
		return externalAccount{}, err
	}
	rawID, _ := tok.Extra("id_token").(string)
	idToken, err := provider.Verifier(&oidc.Config{ClientID: cfg.ClientID}).Verify(ctx, rawID)
	if err != nil {
		return externalAccount{}, err
	}
	if idToken.Nonce != fs.Nonce {
		return externalAccount{}, errors.New("nonce mismatch")
	}

	claims := map[string]any{}
	if err := idToken.Claims(&claims); err != nil {
		return externalAccount{}, err
	}
	// Some providers only put email or picture in the userinfo answer: it fills the missing claims.
	if info, err := provider.UserInfo(ctx, oauth2.StaticTokenSource(tok)); err == nil {
		extra := map[string]any{}
		if info.Claims(&extra) == nil && (extra["sub"] == nil || extra["sub"] == claims["sub"]) {
			for k, v := range extra {
				if _, ok := claims[k]; !ok {
					claims[k] = v
				}
			}
		}
	}

	roles := claimRoles(claims, s.RolesClaim)
	if len(s.AllowedRoles) > 0 && !slices.ContainsFunc(s.AllowedRoles, func(r string) bool { return slices.Contains(roles, r) }) {
		return externalAccount{}, reasonError("role-denied")
	}

	email, _ := claims["email"].(string)
	verified, _ := claims["email_verified"].(bool)
	if !s.RequireVerifiedEmail && email != "" {
		verified = true // the admin trusts this provider's addresses (e.g. one backed by your own LDAP)
	}
	name := firstString(claims, "name", "preferred_username", "nickname")
	if name == "" {
		name, _, _ = strings.Cut(email, "@")
	}
	picture, _ := claims["picture"].(string)

	var emailPtr *string
	if email != "" {
		emailPtr = &email
	}
	return externalAccount{
		identity:      users.Identity{Provider: providerOIDC, Subject: idToken.Subject},
		profile:       users.User{DisplayName: name, AvatarURL: picture, Email: emailPtr},
		emailVerified: verified,
		roles:         roles,
	}, nil
}

// claimRoles reads the roles at a claim path ("groups", "realm_access.roles", `\.` for a
// literal dot). The value may be a list or a comma-separated string.
func claimRoles(claims map[string]any, path string) []string {
	if path == "" {
		return nil
	}
	var value any = claims
	for _, key := range strings.Split(strings.ReplaceAll(path, `\.`, "\x00"), ".") {
		m, ok := value.(map[string]any)
		if !ok {
			return nil
		}
		value = m[strings.ReplaceAll(key, "\x00", ".")]
	}
	var roles []string
	switch v := value.(type) {
	case []any:
		for _, item := range v {
			if role, ok := item.(string); ok && role != "" {
				roles = append(roles, role)
			}
		}
	case string:
		for _, role := range strings.Split(v, ",") {
			if role = strings.TrimSpace(role); role != "" {
				roles = append(roles, role)
			}
		}
	}
	return roles
}

func firstString(claims map[string]any, keys ...string) string {
	for _, k := range keys {
		if v, _ := claims[k].(string); strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}
