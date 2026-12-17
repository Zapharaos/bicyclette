package auth

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/spf13/viper"
	"go.uber.org/zap"
)

// SettingStore keeps the switches the admin panel changes (admin.Store).
type SettingStore interface {
	Setting(ctx context.Context, key string) (string, bool, error)
	SetSetting(ctx context.Context, key, value string) error
}

const switchesKey = "auth.switches"

// Switches are the sign-in settings the admin panel can turn on and off.
// A switch the configuration turns off stays off: the config is the ceiling.
type Switches struct {
	Registration bool `json:"registration"`
	StravaSignIn bool `json:"stravaSignIn"`
	StravaSignUp bool `json:"stravaSignUp"`
}

func (s Settings) switches() Switches {
	return Switches{Registration: s.Registration, StravaSignIn: s.Strava.SignIn, StravaSignUp: s.Strava.SignUp}
}

// current returns the configuration with the admin's switches applied.
func (a *Auth) current(ctx context.Context) (Settings, error) {
	s := a.settings
	if a.store == nil {
		return s, nil
	}
	raw, found, err := a.store.Setting(ctx, switchesKey)
	if err != nil || !found {
		return s, err
	}
	var sw Switches
	if err := json.Unmarshal([]byte(raw), &sw); err != nil {
		return s, err
	}
	s.Registration = s.Registration && sw.Registration
	s.Strava.SignIn = s.Strava.SignIn && sw.StravaSignIn
	s.Strava.SignUp = s.Strava.SignUp && sw.StravaSignUp
	return s, nil
}

// AdminSwitches is what the admin panel shows: the switches and which ones the configuration locks off.
type AdminSwitches struct {
	Switches
	Locked          Switches `json:"locked"`
	StravaAvailable bool     `json:"stravaAvailable"`
}

// GetSwitches answers the sign-in switches (permission admin.settings.update).
func (a *Auth) GetSwitches(w http.ResponseWriter, r *http.Request) {
	s, err := a.current(r.Context())
	if err != nil {
		zap.L().Error("GetSwitches", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	cfg := a.settings.switches()
	writeJSON(w, AdminSwitches{
		Switches:        s.switches(),
		Locked:          Switches{Registration: !cfg.Registration, StravaSignIn: !cfg.StravaSignIn, StravaSignUp: !cfg.StravaSignUp},
		StravaAvailable: a.settings.Strava.Configured,
	})
}

// SetSwitches saves the sign-in switches (permission admin.settings.update).
// Turning on a switch the configuration locks off is refused.
func (a *Auth) SetSwitches(w http.ResponseWriter, r *http.Request) {
	var in Switches
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&in); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	cfg := a.settings.switches()
	if (in.Registration && !cfg.Registration) || (in.StravaSignIn && !cfg.StravaSignIn) || (in.StravaSignUp && !cfg.StravaSignUp) {
		http.Error(w, "locked-by-config", http.StatusConflict)
		return
	}
	raw, _ := json.Marshal(in)
	if err := a.store.SetSetting(r.Context(), switchesKey, string(raw)); err != nil {
		zap.L().Error("SetSwitches", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	zap.L().Info("Sign-in switches changed", zap.Any("switches", in))
	a.GetSwitches(w, r)
}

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

// OIDCSettings configures one OpenID Connect provider (tinyauth, Authelia, Keycloak…).
type OIDCSettings struct {
	Enabled              bool     `json:"enabled"`
	ProviderName         string   `json:"providerName"`
	IssuerURL            string   `json:"issuerUrl"`
	ClientID             string   `json:"clientId"`
	ClientSecret         string   `json:"-"`
	RedirectURL          string   `json:"redirectUrl"`
	Scopes               []string `json:"scopes"`
	RequireVerifiedEmail bool     `json:"requireVerifiedEmail"`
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
			IssuerURL:            strings.TrimRight(viper.GetString("auth.oidc.issuer_url"), "/"),
			ClientID:             viper.GetString("auth.oidc.client_id"),
			ClientSecret:         viper.GetString("auth.oidc.client_secret"),
			RedirectURL:          viper.GetString("auth.oidc.redirect_url"),
			Scopes:               viper.GetStringSlice("auth.oidc.scopes"),
			RequireVerifiedEmail: viper.GetBool("auth.oidc.require_verified_email"),
		},
	}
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
	ID   string `json:"id"`
	Name string `json:"name"`
}

// PublicConfig tells the frontend which providers to offer.
type PublicConfig struct {
	SignIn   []PublicProvider `json:"signIn"`
	Linkable []string         `json:"linkable"`
	// Password: the username and password form is always offered (the default admin uses it).
	Password bool `json:"password"`
}

// Config answers the sign-in options (public: the login page needs it).
func (a *Auth) Config(w http.ResponseWriter, r *http.Request) {
	s, err := a.current(r.Context())
	if err != nil {
		zap.L().Error("Config", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	cfg := PublicConfig{SignIn: []PublicProvider{}, Linkable: []string{}, Password: true}
	if s.signInEnabled(providerOIDC) {
		name := s.OIDC.ProviderName
		if name == "" {
			name = "SSO"
		}
		cfg.SignIn = append(cfg.SignIn, PublicProvider{ID: providerOIDC, Name: name})
	}
	if s.signInEnabled(providerStrava) {
		cfg.SignIn = append(cfg.SignIn, PublicProvider{ID: providerStrava, Name: "Strava"})
	}
	for _, p := range []string{providerOIDC, providerStrava} {
		if s.linkable(p) {
			cfg.Linkable = append(cfg.Linkable, p)
		}
	}
	writeJSON(w, cfg)
}
