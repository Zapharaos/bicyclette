package auth

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strings"

	"go.uber.org/zap"
)

const oidcKey = "auth.oidc"

// storedOIDC is the app_settings value saved from the admin panel: the settings, and the
// client secret sealed like the provider tokens (auth.token_encryption_key).
type storedOIDC struct {
	Settings OIDCSettings `json:"settings"`
	Secret   []byte       `json:"secret,omitempty"`
}

// oidcFromStore returns the SSO settings saved in the admin panel, if any. They replace
// the auth.oidc configuration as a whole.
func (a *Auth) oidcFromStore(ctx context.Context) (OIDCSettings, bool, error) {
	raw, found, err := a.store.Setting(ctx, oidcKey)
	if err != nil || !found {
		return OIDCSettings{}, false, err
	}
	var stored storedOIDC
	if err := json.Unmarshal([]byte(raw), &stored); err != nil {
		return OIDCSettings{}, false, err
	}
	if len(stored.Secret) > 0 {
		if stored.Settings.ClientSecret, err = a.sealer.open(stored.Secret); err != nil {
			return OIDCSettings{}, false, err
		}
	}
	return stored.Settings, true, nil
}

// SSOSettings is the admin panel's view of the SSO settings: never the secret, only whether one is set.
type SSOSettings struct {
	OIDCSettings
	ClientSecretSet bool `json:"clientSecretSet" validate:"required"`
}

// SSOSettingsInput saves the SSO settings. An empty clientSecret keeps the current one.
type SSOSettingsInput struct {
	OIDCSettings
	ClientSecret string `json:"clientSecret"`
}

// GetSSO answers the SSO settings in effect (superadmin: they decide who is superadmin).
//
//	@Id				GetSSOSettings
//	@Summary		Single sign-on settings
//	@Description	Superadmin only. The configuration's auth.oidc until saved here.
//	@Tags			Admin
//	@Security		Session
//	@Produce		json
//	@Success		200	{object}	SSOSettings
//	@Failure		403	"Permission denied"
//	@Router			/api/v1/admin/settings/sso [get]
func (a *Auth) GetSSO(w http.ResponseWriter, r *http.Request) {
	s, err := a.current(r.Context())
	if err != nil {
		zap.L().Error("GetSSO", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	out := SSOSettings{OIDCSettings: s.OIDC, ClientSecretSet: s.OIDC.ClientSecret != ""}
	writeJSON(w, out)
}

// SetSSO saves the SSO settings (superadmin only).
//
//	@Id				SetSSOSettings
//	@Summary		Change the single sign-on settings
//	@Description	Superadmin only. An empty clientSecret keeps the current one.
//	@Tags			Admin
//	@Security		Session
//	@Accept			json
//	@Produce		json
//	@Param			settings	body		SSOSettingsInput	true	"Settings"
//	@Success		200			{object}	SSOSettings
//	@Failure		400			{string}	string	"oidc-settings-incomplete, oidc-icon-url-invalid, oidc-role-mapping-invalid"
//	@Failure		403			"Permission denied"
//	@Router			/api/v1/admin/settings/sso [put]
func (a *Auth) SetSSO(w http.ResponseWriter, r *http.Request) {
	var in SSOSettingsInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&in); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	s := in.OIDCSettings
	s.ProviderName = strings.TrimSpace(s.ProviderName)
	// A trailing slash is part of the issuer: discovery compares it exactly.
	s.IssuerURL = strings.TrimSpace(s.IssuerURL)
	s.ClientID = strings.TrimSpace(s.ClientID)
	s.RedirectURL = strings.TrimSpace(s.RedirectURL)
	s.RolesClaim = strings.TrimSpace(s.RolesClaim)
	s.Scopes, s.AllowedRoles, s.AdminRoles, s.RoleMapping = cleanList(s.Scopes), cleanList(s.AllowedRoles), cleanList(s.AdminRoles), cleanList(s.RoleMapping)
	if icon := strings.TrimSpace(s.IconURL); icon != "" && iconURL(icon) == "" {
		http.Error(w, "oidc-icon-url-invalid", http.StatusBadRequest)
		return
	}
	s.IconURL = iconURL(s.IconURL)
	if s.Enabled && (s.IssuerURL == "" || s.ClientID == "" || s.RedirectURL == "") {
		http.Error(w, "oidc-settings-incomplete", http.StatusBadRequest)
		return
	}
	for _, line := range s.RoleMapping {
		if from, to, ok := strings.Cut(line, ":"); !ok || strings.TrimSpace(from) == "" || strings.TrimSpace(to) == "" {
			http.Error(w, "oidc-role-mapping-invalid", http.StatusBadRequest)
			return
		}
	}

	secret := in.ClientSecret
	if secret == "" {
		current, err := a.current(r.Context())
		if err != nil {
			zap.L().Error("SetSSO: current", zap.Error(err))
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		secret = current.OIDC.ClientSecret
	}
	stored := storedOIDC{Settings: s}
	if secret != "" {
		sealed, err := a.sealer.seal(secret)
		if err != nil {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		stored.Secret = sealed
	}
	raw, _ := json.Marshal(stored) //nolint:gosec // Secret is the sealed (AES-GCM) client secret, never the plain one
	if err := a.store.SetSetting(r.Context(), oidcKey, string(raw)); err != nil {
		zap.L().Error("SetSSO", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	zap.L().Info("SSO settings changed", zap.String("issuer", s.IssuerURL), zap.Bool("enabled", s.Enabled))
	a.GetSSO(w, r)
}

func cleanList(values []string) []string {
	out := []string{}
	for _, v := range values {
		if v = strings.TrimSpace(v); v != "" && !slices.Contains(out, v) {
			out = append(out, v)
		}
	}
	return out
}

// mapRoles turns the provider roles into app roles: managed are the roles the provider
// decides, granted those of them the person gets. The admin roles grant superadmin; each
// mapping line "provider role:app role" grants that app role.
func mapRoles(roles []string, s OIDCSettings) (managed, granted []string) {
	has := func(want []string) bool {
		return slices.ContainsFunc(want, func(r string) bool { return slices.Contains(roles, r) })
	}
	if len(s.AdminRoles) > 0 {
		managed = append(managed, superadminRole)
		if has(s.AdminRoles) {
			granted = append(granted, superadminRole)
		}
	}
	for _, line := range s.RoleMapping {
		from, to, ok := strings.Cut(line, ":")
		if !ok {
			continue
		}
		from, to = strings.TrimSpace(from), strings.TrimSpace(to)
		if !slices.Contains(managed, to) {
			managed = append(managed, to)
		}
		if slices.Contains(roles, from) && !slices.Contains(granted, to) {
			granted = append(granted, to)
		}
	}
	return managed, granted
}

// superadminRole is the app role the provider's admin roles grant (admin.SuperadminRole).
const superadminRole = "superadmin"
