package handlers

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/Zapharaos/bicyclette/backend/internal/admin"
	"github.com/Zapharaos/bicyclette/backend/internal/auth"
	"github.com/Zapharaos/bicyclette/backend/internal/users"
	"go.uber.org/zap"
)

// GetHealth reports that the server is up and its database answers.
//
//	@Id			GetHealth
//	@Summary	Health check
//	@Tags		Health
//	@Success	200
//	@Failure	503	"The database does not answer"
//	@Router		/api/v1/health [get]
func GetHealth(ping func(context.Context) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second) // under the 5 s of the container healthcheck
		defer cancel()
		if err := ping(ctx); err != nil {
			zap.L().Error("Health: database", zap.Error(err))
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
	}
}

// Me is the signed-in rider with the providers linked to the account.
type Me struct {
	users.User
	Identities  []users.Identity `json:"identities" validate:"required"`
	Permissions []string         `json:"permissions" validate:"required"`
}

// GetMe returns the signed-in user, the providers linked to the account and what their roles allow.
//
//	@Id			GetMe
//	@Summary	The signed-in rider
//	@Tags		User
//	@Produce	json
//	@Security	Bearer
//	@Success	200	{object}	Me
//	@Failure	401	"Not signed in"
//	@Router		/api/v1/user/me [get]
func GetMe(store users.Store, adm *admin.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, _ := auth.UserID(r.Context())
		u, found, err := store.Get(r.Context(), id)
		if err != nil {
			zap.L().Error("GetMe", zap.Error(err))
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		if !found {
			// Token for an account that no longer exists.
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		ids, err := store.Identities(r.Context(), id)
		if err != nil {
			zap.L().Error("GetMe identities", zap.Error(err))
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		perms, err := adm.UserPermissions(r.Context(), id)
		if err != nil {
			zap.L().Error("GetMe permissions", zap.Error(err))
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(Me{User: u, Identities: ids, Permissions: perms})
	}
}

var usernamePattern = regexp.MustCompile(`^[A-Za-z0-9_.-]{3,32}$`)

// maxAvatarURL fits a 256 px picture as a data URL, which the app makes before sending.
const maxAvatarURL = 200 << 10

// validAvatar accepts none, a link, or an embedded picture that really is what it says.
func validAvatar(a string) bool {
	if a == "" || len(a) <= maxAvatarURL && strings.HasPrefix(a, "https://") {
		return true
	}
	kind, data, _ := strings.Cut(a, ";base64,")
	if len(a) > maxAvatarURL || !slices.Contains([]string{"data:image/png", "data:image/jpeg", "data:image/webp"}, kind) {
		return false
	}
	raw, err := base64.StdEncoding.DecodeString(data)
	return err == nil && "data:"+http.DetectContentType(raw) == kind
}

// validProfile trims the names and refuses what the settings screen cannot send.
func validProfile(p *users.Profile) bool {
	p.Username, p.FirstName, p.LastName = strings.TrimSpace(p.Username), strings.TrimSpace(p.FirstName), strings.TrimSpace(p.LastName)
	return validAvatar(p.AvatarURL) && (p.Username == "" || usernamePattern.MatchString(p.Username)) &&
		utf8.RuneCountInString(p.FirstName) <= 100 && utf8.RuneCountInString(p.LastName) <= 100
}

// UpdateMe saves the signed-in rider's username, names and picture.
//
//	@Id			UpdateMe
//	@Summary	Edit my profile
//	@Tags		User
//	@Accept		json
//	@Produce	json
//	@Security	Bearer
//	@Param		profile	body	users.Profile	true	"The profile"
//	@Success	200	{object}	users.User
//	@Failure	400	"Invalid profile"
//	@Failure	409	"Username taken"
//	@Router		/api/v1/user/me [put]
func UpdateMe(store users.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var p users.Profile
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxAvatarURL+4096)).Decode(&p); err != nil || !validProfile(&p) {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		id, _ := auth.UserID(r.Context())
		u, err := store.UpdateProfile(r.Context(), id, p)
		switch {
		case errors.Is(err, users.ErrUsernameTaken):
			w.WriteHeader(http.StatusConflict)
		case err != nil:
			zap.L().Error("UpdateMe", zap.Error(err))
			w.WriteHeader(http.StatusInternalServerError)
		default:
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(u)
		}
	}
}
