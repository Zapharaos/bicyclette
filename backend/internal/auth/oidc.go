package auth

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/Zapharaos/bicyclette/backend/internal/users"
	"github.com/coreos/go-oidc/v3/oidc"
	"go.uber.org/zap"
	"golang.org/x/oauth2"
)

// providerClient reads the provider's settings and keys: one that hangs must not hold sign-ins up.
var providerClient = &http.Client{Timeout: 10 * time.Second}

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
	provider := c.providers[s.IssuerURL]
	c.mu.Unlock()
	if provider == nil {
		// Not under the lock: a slow provider would queue everyone. Two discoveries at once are harmless.
		// Discovery must outlive the request: the provider keeps the context to refresh its keys.
		var err error
		if provider, err = oidc.NewProvider(oidc.ClientContext(context.WithoutCancel(ctx), providerClient), s.IssuerURL); err != nil {
			return nil, nil, err
		}
		c.mu.Lock()
		if c.providers == nil {
			c.providers = map[string]*oidc.Provider{}
		}
		c.providers[s.IssuerURL] = provider
		c.mu.Unlock()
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
	acc, err := identify(ctx, provider, s, tok, idToken.Subject, claims)
	acc.refreshToken = tok.RefreshToken
	return acc, err
}

// refresh trades a refresh token for new tokens. The provider refuses (invalid_grant) once the access is withdrawn.
func (c *oidcClient) refresh(ctx context.Context, s OIDCSettings, refreshToken string) (*oauth2.Token, error) {
	_, cfg, err := c.setup(ctx, s)
	if err != nil {
		return nil, err
	}
	return cfg.TokenSource(oidc.ClientContext(ctx, providerClient), &oauth2.Token{RefreshToken: refreshToken}).Token()
}

// refreshed reads who the refreshed tokens are about. The new ID token is optional: userinfo can say it all.
func (c *oidcClient) refreshed(ctx context.Context, s OIDCSettings, tok *oauth2.Token, subject string) (externalAccount, error) {
	provider, cfg, err := c.setup(ctx, s)
	if err != nil {
		return externalAccount{}, err
	}
	ctx = oidc.ClientContext(ctx, providerClient)
	claims := map[string]any{}
	if rawID, _ := tok.Extra("id_token").(string); rawID != "" {
		idToken, err := provider.Verifier(&oidc.Config{ClientID: cfg.ClientID}).Verify(ctx, rawID)
		if err != nil {
			return externalAccount{}, err
		}
		if idToken.Subject != subject {
			return externalAccount{}, errors.New("refreshed ID token is about another user")
		}
		if err := idToken.Claims(&claims); err != nil {
			return externalAccount{}, err
		}
	} else if _, err := userInfo(ctx, provider, tok, subject); err != nil {
		return externalAccount{}, fmt.Errorf("no ID token, and userinfo: %w", err)
	}
	return identify(ctx, provider, s, tok, subject, claims)
}

// identify reads who the tokens are about, and refuses people without an allowed role.
func identify(ctx context.Context, provider *oidc.Provider, s OIDCSettings, tok *oauth2.Token, subject string, claims map[string]any) (externalAccount, error) {
	// Some providers only put email or picture in the userinfo answer: it fills the missing claims.
	if provider.UserInfoEndpoint() != "" {
		if extra, err := userInfo(ctx, provider, tok, subject); err == nil {
			mergeUserInfo(claims, extra)
		} else if _, sent := claimRoles(claims, s.RolesClaim); s.usesRoles() && !sent {
			// Unknown roles are not "no roles": going on would remove the managed ones.
			return externalAccount{}, fmt.Errorf("userinfo, needed for the roles: %w", err)
		} else {
			zap.L().Warn("OIDC userinfo failed, using the ID token alone", zap.Error(err))
		}
	}

	roles, sent := claimRoles(claims, s.RolesClaim)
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
		identity:      users.Identity{Provider: providerOIDC, Subject: subject},
		profile:       users.User{DisplayName: name, AvatarURL: picture, Email: emailPtr},
		emailVerified: verified,
		roles:         roles,
		rolesSent:     sent,
	}, nil
}

func userInfo(ctx context.Context, provider *oidc.Provider, tok *oauth2.Token, subject string) (map[string]any, error) {
	info, err := provider.UserInfo(ctx, oauth2.StaticTokenSource(tok))
	if err != nil {
		return nil, err
	}
	if info.Subject != subject {
		return nil, errors.New("userinfo is about another user")
	}
	extra := map[string]any{}
	return extra, info.Claims(&extra)
}

// mergeUserInfo fills the claims missing from the ID token. email_verified only counts for
// the email it came with: it must not vouch for a different one in the ID token.
func mergeUserInfo(claims, extra map[string]any) {
	if email, ok := claims["email"].(string); ok {
		if other, _ := extra["email"].(string); !strings.EqualFold(email, other) {
			delete(extra, "email_verified")
		}
	}
	for k, v := range extra {
		if _, ok := claims[k]; !ok {
			claims[k] = v
		}
	}
}

// claimRoles reads the roles at a claim path ("groups", "realm_access.roles", `\.` for a
// literal dot). The value may be a list or a comma-separated string.
// sent is false when there is nothing readable there, which is not the same as an empty list.
func claimRoles(claims map[string]any, path string) (roles []string, sent bool) {
	if path == "" {
		return nil, false
	}
	var value any = claims
	for _, key := range strings.Split(strings.ReplaceAll(path, `\.`, "\x00"), ".") {
		m, ok := value.(map[string]any)
		if !ok {
			return nil, false
		}
		if value, ok = m[strings.ReplaceAll(key, "\x00", ".")]; !ok {
			return nil, false
		}
	}
	switch v := value.(type) {
	case nil: // how some providers write an empty list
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
	default:
		return nil, false
	}
	return roles, true
}

func firstString(claims map[string]any, keys ...string) string {
	for _, k := range keys {
		if v, _ := claims[k].(string); strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}
