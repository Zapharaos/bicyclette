package auth

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"

	"go.uber.org/zap"
)

const stravaKey = "auth.strava"

// StravaApp is the Strava API application, as the admin panel shows it: never the secret,
// only whether one is set.
type StravaApp struct {
	ClientID        string `json:"clientId" validate:"required"`
	RedirectURL     string `json:"redirectUrl" validate:"required"`
	ClientSecretSet bool   `json:"clientSecretSet" validate:"required"`
}

// StravaAppInput saves the Strava application. An empty clientSecret keeps the current one;
// an empty clientId turns Strava off.
type StravaAppInput struct {
	ClientID     string `json:"clientId"`
	ClientSecret string `json:"clientSecret"`
	RedirectURL  string `json:"redirectUrl"`
}

// storedStrava is the app_settings value: the app, and its client secret sealed like the tokens.
type storedStrava struct {
	ClientID    string `json:"clientId"`
	RedirectURL string `json:"redirectUrl"`
	Secret      []byte `json:"secret,omitempty"`
}

type stravaApp struct{ ClientID, ClientSecret, RedirectURL string }

// stravaFromStore returns the Strava app saved in the admin panel, if any. It replaces
// auth.strava.client_id, client_secret and redirect_url from the configuration.
func (a *Auth) stravaFromStore(ctx context.Context) (stravaApp, bool, error) {
	raw, found, err := a.store.Setting(ctx, stravaKey)
	if err != nil || !found {
		return stravaApp{}, false, err
	}
	var stored storedStrava
	if err := json.Unmarshal([]byte(raw), &stored); err != nil {
		return stravaApp{}, false, err
	}
	app := stravaApp{ClientID: stored.ClientID, RedirectURL: stored.RedirectURL}
	if len(stored.Secret) > 0 {
		if app.ClientSecret, err = a.sealer.open(stored.Secret); err != nil {
			return stravaApp{}, false, err
		}
	}
	return app, true, nil
}

// GetStravaApp answers the Strava application in effect (superadmin only: a rider signing in with Strava is sent to its redirect URL).
//
//	@Id				GetStravaApp
//	@Summary		Strava application
//	@Description	Superadmin only. The configuration's auth.strava until saved here.
//	@Tags			Admin
//	@Security		Session
//	@Produce		json
//	@Success		200	{object}	StravaApp
//	@Failure		403	"Permission denied"
//	@Router			/api/v1/admin/settings/strava [get]
func (a *Auth) GetStravaApp(w http.ResponseWriter, r *http.Request) {
	s, err := a.current(r.Context())
	if err != nil {
		zap.L().Error("GetStravaApp", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	writeJSON(w, StravaApp{ClientID: s.Strava.ClientID, RedirectURL: s.Strava.RedirectURL, ClientSecretSet: s.Strava.ClientSecret != ""})
}

// SetStravaApp saves the Strava application (superadmin only: a rider signing in with Strava is sent to its redirect URL).
//
//	@Id				SetStravaApp
//	@Summary		Change the Strava application
//	@Description	Superadmin only. An empty clientSecret keeps the current one; an empty clientId turns Strava off.
//	@Tags			Admin
//	@Security		Session
//	@Accept			json
//	@Produce		json
//	@Param			app	body		StravaAppInput	true	"Strava application"
//	@Success		200	{object}	StravaApp
//	@Failure		400	{string}	string	"strava-settings-incomplete"
//	@Failure		403	"Permission denied"
//	@Router			/api/v1/admin/settings/strava [put]
func (a *Auth) SetStravaApp(w http.ResponseWriter, r *http.Request) {
	var in StravaAppInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<12)).Decode(&in); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	stored := storedStrava{ClientID: strings.TrimSpace(in.ClientID), RedirectURL: strings.TrimSpace(in.RedirectURL)}
	if stored.ClientID != "" && stored.RedirectURL == "" {
		http.Error(w, "strava-settings-incomplete", http.StatusBadRequest)
		return
	}
	secret := strings.TrimSpace(in.ClientSecret)
	if secret == "" && stored.ClientID != "" {
		current, err := a.current(r.Context())
		if err != nil {
			zap.L().Error("SetStravaApp: current", zap.Error(err))
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		secret = current.Strava.ClientSecret
	}
	if secret != "" {
		sealed, err := a.sealer.seal(secret)
		if err != nil {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		stored.Secret = sealed
	}
	raw, _ := json.Marshal(stored) //nolint:gosec // Secret is the sealed (AES-GCM) client secret, never the plain one
	if err := a.store.SetSetting(r.Context(), stravaKey, string(raw)); err != nil {
		zap.L().Error("SetStravaApp", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	zap.L().Info("Strava application changed", zap.String("client_id", stored.ClientID))
	a.GetStravaApp(w, r)
}
