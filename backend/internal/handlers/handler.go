package handlers

import (
	"encoding/json"
	"net/http"

	"github.com/Zapharaos/bicyclette/backend/internal/auth"
	"github.com/Zapharaos/bicyclette/backend/internal/users"
	"go.uber.org/zap"
)

// GetHealth reports that the server is up.
func GetHealth(w http.ResponseWriter, _ *http.Request) {
	w.WriteHeader(http.StatusOK)
}

// GetMe returns the signed-in user.
func GetMe(store users.Store) http.HandlerFunc {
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
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(u)
	}
}
