package admin

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"

	"github.com/Zapharaos/bicyclette/backend/internal/auth"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/lib/pq"
	"go.uber.org/zap"
)

// Has reports whether perms grant permission ("*" grants everything).
func Has(perms []string, permission string) bool {
	return slices.Contains(perms, "*") || slices.Contains(perms, permission)
}

// Require refuses riders whose roles do not grant permission. Use after auth.Middleware.
func (s *Store) Require(permission string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			userID, _ := auth.UserID(r.Context())
			perms, err := s.UserPermissions(r.Context(), userID)
			if err != nil {
				zap.L().Error("Require: permissions", zap.Error(err))
				w.WriteHeader(http.StatusInternalServerError)
				return
			}
			if !Has(perms, permission) {
				w.WriteHeader(http.StatusForbidden)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func (s *Store) ListRiders(w http.ResponseWriter, r *http.Request) {
	v, err := s.Riders(r.Context())
	respond(w, v, err)
}

func (s *Store) ListRoles(w http.ResponseWriter, r *http.Request) {
	v, err := s.Roles(r.Context())
	respond(w, v, err)
}

func (s *Store) ListPermissions(w http.ResponseWriter, r *http.Request) {
	v, err := s.Permissions(r.Context())
	respond(w, v, err)
}

type roleInput struct {
	Name        string   `json:"name"`
	Permissions []string `json:"permissions"`
}

// CreateRole and UpdateRole take {name, permissions}.
func (s *Store) CreateRole(w http.ResponseWriter, r *http.Request) {
	s.saveRole(w, r, uuid.Nil)
}

func (s *Store) UpdateRole(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	s.saveRole(w, r, id)
}

func (s *Store) saveRole(w http.ResponseWriter, r *http.Request, id uuid.UUID) {
	var in roleInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<14)).Decode(&in); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || len(in.Name) > 100 || strings.EqualFold(in.Name, SuperadminRole) {
		http.Error(w, "role-name-invalid", http.StatusBadRequest)
		return
	}
	id, err := s.SaveRole(r.Context(), id, in.Name, in.Permissions)
	var pqErr *pq.Error
	switch {
	case errors.Is(err, sql.ErrNoRows):
		w.WriteHeader(http.StatusNotFound)
	case errors.As(err, &pqErr) && pqErr.Code == "23505":
		http.Error(w, "role-name-taken", http.StatusConflict)
	case err != nil:
		zap.L().Error("SaveRole", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
	default:
		writeJSON(w, map[string]uuid.UUID{"id": id})
	}
}

func (s *Store) RemoveRole(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	switch err := s.DeleteRole(r.Context(), id); {
	case errors.Is(err, sql.ErrNoRows):
		w.WriteHeader(http.StatusNotFound)
	case err != nil:
		zap.L().Error("DeleteRole", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

// UpdateRiderRoles takes {roles: [names]}.
func (s *Store) UpdateRiderRoles(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	var in struct {
		Roles []string `json:"roles"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<12)).Decode(&in); err != nil || in.Roles == nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	// Granting superadmin takes superadmin: an admin cannot promote anyone above themselves.
	userID, _ := auth.UserID(r.Context())
	perms, err := s.UserPermissions(r.Context(), userID)
	if err != nil {
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	if !Has(perms, "*") {
		riders, err := s.Riders(r.Context())
		if err != nil {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		for _, rider := range riders {
			if rider.ID == id && slices.Contains(rider.Roles, SuperadminRole) != slices.Contains(in.Roles, SuperadminRole) {
				w.WriteHeader(http.StatusForbidden)
				return
			}
		}
	}
	switch err := s.SetUserRoles(r.Context(), id, in.Roles); {
	case errors.Is(err, ErrLastSuperadmin):
		http.Error(w, "last-superadmin", http.StatusConflict)
	case err != nil:
		zap.L().Error("SetUserRoles", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

func respond(w http.ResponseWriter, v any, err error) {
	if err != nil {
		zap.L().Error("admin", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	writeJSON(w, v)
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}
