package auth

import (
	"net/http"
	"strings"

	"github.com/spf13/viper"
)

// Settings decides who may sign in and sign up, and how.
type Settings struct {
	// Registration lets people without an account create one (any provider).
	Registration bool
	Strava       StravaSettings
	OIDC         OIDCSettings
}

// StravaSettings: Strava is always linkable (ride upload) once the app is configured;
// signing in and signing up with it are separate choices.
type StravaSettings struct {
	Configured bool
	SignIn     bool
	// SignUp lets an unknown Strava athlete create an account. Off by default:
	// anyone has a Strava account, so new accounts should come from your own provider.
	SignUp bool
}

// OIDCSettings configures one OpenID Connect provider (Authelia, Authentik, Keycloak, tinyauth, Google…).
type OIDCSettings struct {
	Enabled              bool     `json:"enabled"`
	ProviderName         string   `json:"providerName"`
	IconURL              string   `json:"iconUrl"`
	IssuerURL            string   `json:"issuerUrl"`
	ClientID             string   `json:"clientId"`
	ClientSecret         string   `json:"-"`
	RedirectURL          string   `json:"redirectUrl"`
	Scopes               []string `json:"scopes"`
	RequireVerifiedEmail bool     `json:"requireVerifiedEmail"`
	// RolesClaim is where the ID token lists the person's roles or groups ("groups",
	// "realm_access.roles"; `\.` for a literal dot).
	RolesClaim string `json:"rolesClaim"`
	// AllowedRoles: when set, only people with one of these provider roles may sign in.
	AllowedRoles []string `json:"allowedRoles"`
}

// SettingsFromConfig reads the auth.* configuration.
func SettingsFromConfig() Settings {
	return Settings{
		Registration: viper.GetBool("auth.registration.enabled"),
		Strava: StravaSettings{
			Configured: viper.GetString("auth.strava.client_id") != "" && viper.GetString("auth.strava.client_secret") != "",
			SignIn:     viper.GetBool("auth.strava.sign_in"),
			SignUp:     viper.GetBool("auth.strava.sign_up"),
		},
		OIDC: OIDCSettings{
			Enabled:              viper.GetBool("auth.oidc.enabled"),
			ProviderName:         viper.GetString("auth.oidc.provider_name"),
			IconURL:              iconURL(viper.GetString("auth.oidc.icon_url")),
			IssuerURL:            strings.TrimRight(viper.GetString("auth.oidc.issuer_url"), "/"),
			ClientID:             viper.GetString("auth.oidc.client_id"),
			ClientSecret:         viper.GetString("auth.oidc.client_secret"),
			RedirectURL:          viper.GetString("auth.oidc.redirect_url"),
			Scopes:               viper.GetStringSlice("auth.oidc.scopes"),
			RequireVerifiedEmail: viper.GetBool("auth.oidc.require_verified_email"),
			RolesClaim:           viper.GetString("auth.oidc.roles_claim"),
			AllowedRoles:         viper.GetStringSlice("auth.oidc.allowed_roles"),
		},
	}
}

// iconURL keeps only http(s) and inline image URLs: anything else (javascript:…) is dropped.
func iconURL(raw string) string {
	raw = strings.TrimSpace(raw)
	lower := strings.ToLower(raw)
	if strings.HasPrefix(lower, "https://") || strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "data:image/") {
		return raw
	}
	return ""
}

func (o OIDCSettings) usable() bool {
	return o.Enabled && o.IssuerURL != "" && o.ClientID != "" && o.RedirectURL != ""
}

func (s Settings) linkable(provider string) bool {
	switch provider {
	case providerStrava:
		return s.Strava.Configured
	case providerOIDC:
		return s.OIDC.usable()
	}
	return false
}

func (s Settings) signInEnabled(provider string) bool {
	switch provider {
	case providerStrava:
		return s.Strava.Configured && s.Strava.SignIn
	case providerOIDC:
		return s.OIDC.usable()
	}
	return false
}

func (s Settings) signUpEnabled(provider string) bool {
	if !s.Registration || !s.signInEnabled(provider) {
		return false
	}
	return provider != providerStrava || s.Strava.SignUp
}

// PublicProvider is a sign-in button on the login page.
type PublicProvider struct {
	ID   string `json:"id" validate:"required"`
	Name string `json:"name" validate:"required"`
	// IconURL is shown on the button when set.
	IconURL string `json:"iconUrl,omitempty"`
}

// PublicConfig tells the frontend which providers to offer.
type PublicConfig struct {
	SignIn   []PublicProvider `json:"signIn" validate:"required"`
	Linkable []string         `json:"linkable" validate:"required"`
	// Password: the username and password form is always offered.
	Password bool `json:"password" validate:"required"`
}

// Config answers the sign-in options (public: the login page needs it).
//
//	@Id			AuthConfig
//	@Summary	Sign-in options for the login page
//	@Tags		Auth
//	@Produce	json
//	@Success	200	{object}	PublicConfig
//	@Router		/api/v1/auth/config [get]
func (a *Auth) Config(w http.ResponseWriter, _ *http.Request) {
	cfg := PublicConfig{SignIn: []PublicProvider{}, Linkable: []string{}, Password: true}
	if a.settings.signInEnabled(providerOIDC) {
		name := a.settings.OIDC.ProviderName
		if name == "" {
			name = "single sign-on"
		}
		cfg.SignIn = append(cfg.SignIn, PublicProvider{ID: providerOIDC, Name: name, IconURL: a.settings.OIDC.IconURL})
	}
	if a.settings.signInEnabled(providerStrava) {
		cfg.SignIn = append(cfg.SignIn, PublicProvider{ID: providerStrava, Name: "Strava"})
	}
	for _, p := range []string{providerOIDC, providerStrava} {
		if a.settings.linkable(p) {
			cfg.Linkable = append(cfg.Linkable, p)
		}
	}
	writeJSON(w, cfg)
}
