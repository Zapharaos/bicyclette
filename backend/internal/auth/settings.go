package auth

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/google/uuid"
	"github.com/spf13/viper"
	"go.uber.org/zap"
)

// ErrLastSuperadmin refuses a change that would leave nobody able to run the instance.
var ErrLastSuperadmin = errors.New("the last superadmin cannot lose the role")

// SettingStore keeps what the admin panel changes and the roles SSO hands out (admin.Store).
type SettingStore interface {
	Setting(ctx context.Context, key string) (string, bool, error)
	SetSetting(ctx context.Context, key, value string) error
	// SyncRoles gives the user exactly the granted roles among the managed ones, or answers ErrLastSuperadmin.
	SyncRoles(ctx context.Context, userID uuid.UUID, managed, granted []string) error
	// LosesRoles reports whether the user would lose something without the managed roles.
	// The last superadmin would not: they keep theirs.
	LosesRoles(ctx context.Context, userID uuid.UUID, managed []string) (bool, error)
}

const switchesKey = "auth.switches"

// Switches are the sign-in settings the admin panel can turn on and off.
// A switch the configuration turns off stays off: the config is the ceiling.
type Switches struct {
	Registration bool `json:"registration" validate:"required"`
	StravaSignIn bool `json:"stravaSignIn" validate:"required"`
	StravaSignUp bool `json:"stravaSignUp" validate:"required"`
	OIDCSignUp   bool `json:"oidcSignUp" validate:"required"`
}

func (s Settings) switches() Switches {
	return Switches{Registration: s.Registration, StravaSignIn: s.Strava.SignIn, StravaSignUp: s.Strava.SignUp, OIDCSignUp: s.OIDCSignUp}
}

// current returns the configuration with the admin's switches and SSO settings applied.
func (a *Auth) current(ctx context.Context) (Settings, error) {
	s := a.settings
	if a.store == nil {
		return s, nil
	}
	raw, found, err := a.store.Setting(ctx, switchesKey)
	if err != nil {
		return s, err
	}
	if found {
		sw := Switches{OIDCSignUp: true} // saved before the switch existed: keep SSO sign-up on
		if err := json.Unmarshal([]byte(raw), &sw); err != nil {
			return s, err
		}
		s.Registration = s.Registration && sw.Registration
		s.Strava.SignIn = s.Strava.SignIn && sw.StravaSignIn
		s.Strava.SignUp = s.Strava.SignUp && sw.StravaSignUp
		s.OIDCSignUp = s.OIDCSignUp && sw.OIDCSignUp
	}
	if oidc, found, err := a.oidcFromStore(ctx); err != nil {
		return s, err
	} else if found {
		s.OIDC = oidc
	}
	if app, found, err := a.stravaFromStore(ctx); err != nil {
		return s, err
	} else if found {
		s.Strava.ClientID, s.Strava.ClientSecret, s.Strava.RedirectURL = app.ClientID, app.ClientSecret, app.RedirectURL
		s.Strava.Configured = app.ClientID != "" && app.ClientSecret != ""
	}
	return s, nil
}

// AdminSwitches is what the admin panel shows: the switches and which ones the configuration locks off.
type AdminSwitches struct {
	Switches
	Locked          Switches `json:"locked" validate:"required"`
	StravaAvailable bool     `json:"stravaAvailable" validate:"required"`
}

// GetSwitches answers the sign-in switches (permission admin.settings.update).
//
//	@Id			GetSignInSwitches
//	@Summary	Sign-in switches
//	@Description	Permission admin.settings.update.
//	@Tags		Admin
//	@Security	Session
//	@Produce	json
//	@Success	200	{object}	AdminSwitches
//	@Router		/api/v1/admin/settings/sign-in [get]
//	@Failure	403	"Permission denied"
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
		Locked:          Switches{Registration: !cfg.Registration, StravaSignIn: !cfg.StravaSignIn, StravaSignUp: !cfg.StravaSignUp, OIDCSignUp: !cfg.OIDCSignUp},
		StravaAvailable: s.Strava.Configured,
	})
}

// SetSwitches saves the sign-in switches (permission admin.settings.update).
// Turning on a switch the configuration locks off is refused.
//
//	@Id			SetSignInSwitches
//	@Summary	Change the sign-in switches
//	@Description	Permission admin.settings.update.
//	@Tags		Admin
//	@Security	Session
//	@Accept		json
//	@Produce	json
//	@Param		switches	body	Switches	true	"Switches"
//	@Success	200	{object}	AdminSwitches
//	@Failure	409	{string}	string	"locked-by-config"
//	@Router		/api/v1/admin/settings/sign-in [put]
//	@Failure	403	"Permission denied"
func (a *Auth) SetSwitches(w http.ResponseWriter, r *http.Request) {
	var in Switches
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&in); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	cfg := a.settings.switches()
	if (in.Registration && !cfg.Registration) || (in.StravaSignIn && !cfg.StravaSignIn) || (in.StravaSignUp && !cfg.StravaSignUp) || (in.OIDCSignUp && !cfg.OIDCSignUp) {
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
	// Registration lets people without an account create one (every provider but SSO, which has OIDCSignUp).
	Registration bool
	Strava       StravaSettings
	OIDC         OIDCSettings
	// OIDCSignUp lets an unknown single sign-on user create an account.
	OIDCSignUp bool
}

// StravaSettings: Strava is always linkable (ride upload) once the app is configured;
// signing in and signing up with it are separate choices.
type StravaSettings struct {
	Configured bool
	// The Strava API application (https://www.strava.com/settings/api).
	ClientID     string
	ClientSecret string
	RedirectURL  string
	SignIn       bool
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
	// AdminRoles: provider roles that make the person superadmin (and lose it without them).
	AdminRoles []string `json:"adminRoles"`
	// RoleMapping lines "provider role:app role", synchronized at each sign-in.
	RoleMapping []string `json:"roleMapping"`
}

// SettingsFromConfig reads the auth.* configuration.
func SettingsFromConfig() Settings {
	return Settings{
		Registration: viper.GetBool("auth.registration.enabled"),
		OIDCSignUp:   viper.GetBool("auth.oidc.sign_up"),
		Strava: StravaSettings{
			Configured:   viper.GetString("auth.strava.client_id") != "" && viper.GetString("auth.strava.client_secret") != "",
			ClientID:     viper.GetString("auth.strava.client_id"),
			ClientSecret: viper.GetString("auth.strava.client_secret"),
			RedirectURL:  viper.GetString("auth.strava.redirect_url"),
			SignIn:       viper.GetBool("auth.strava.sign_in"),
			SignUp:       viper.GetBool("auth.strava.sign_up"),
		},
		OIDC: OIDCSettings{
			Enabled:              viper.GetBool("auth.oidc.enabled"),
			ProviderName:         viper.GetString("auth.oidc.provider_name"),
			IconURL:              iconURL(viper.GetString("auth.oidc.icon_url")),
			IssuerURL:            strings.TrimSpace(viper.GetString("auth.oidc.issuer_url")),
			ClientID:             viper.GetString("auth.oidc.client_id"),
			ClientSecret:         viper.GetString("auth.oidc.client_secret"),
			RedirectURL:          viper.GetString("auth.oidc.redirect_url"),
			Scopes:               viper.GetStringSlice("auth.oidc.scopes"),
			RequireVerifiedEmail: viper.GetBool("auth.oidc.require_verified_email"),
			RolesClaim:           viper.GetString("auth.oidc.roles_claim"),
			AllowedRoles:         viper.GetStringSlice("auth.oidc.allowed_roles"),
			AdminRoles:           viper.GetStringSlice("auth.oidc.admin_roles"),
			RoleMapping:          viper.GetStringSlice("auth.oidc.role_mapping"),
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

// usesRoles reports whether a sign-in depends on the provider roles.
func (o OIDCSettings) usesRoles() bool {
	return len(o.AllowedRoles) > 0 || len(o.AdminRoles) > 0 || len(o.RoleMapping) > 0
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
	if !s.signInEnabled(provider) {
		return false
	}
	switch provider {
	case providerStrava:
		return s.Registration && s.Strava.SignUp
	case providerOIDC:
		return s.OIDCSignUp // own switch: the provider already decides who may sign in
	}
	return false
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
			name = "single sign-on"
		}
		cfg.SignIn = append(cfg.SignIn, PublicProvider{ID: providerOIDC, Name: name, IconURL: s.OIDC.IconURL})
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
