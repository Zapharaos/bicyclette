package handlers

import (
	"encoding/json"
	"net/http"

	"github.com/Zapharaos/bicyclette/backend/internal/admin"
	"github.com/Zapharaos/bicyclette/backend/internal/auth"
	"github.com/Zapharaos/bicyclette/backend/internal/users"
	"go.uber.org/zap"
)

// GetHealth reports that the server is up.
//
//	@Id			GetHealth
//	@Summary	Health check
//	@Tags		Health
//	@Success	200
//	@Router		/api/v1/health [get]
func GetHealth(w http.ResponseWriter, _ *http.Request) {
	w.WriteHeader(http.StatusOK)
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
