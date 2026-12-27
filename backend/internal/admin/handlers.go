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

// allowed refuses (403) a change to rights the signed-in rider does not have: someone who may only
// edit roles would otherwise give themself all the others.
func (s *Store) allowed(w http.ResponseWriter, r *http.Request, rights []string) bool {
	userID, _ := auth.UserID(r.Context())
	perms, err := s.UserPermissions(r.Context(), userID)
	if err != nil {
		zap.L().Error("allowed: permissions", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return false
	}
	for _, right := range rights {
		if !Has(perms, right) {
			w.WriteHeader(http.StatusForbidden)
			return false
		}
	}
	return true
}

// roleAllowed is allowed for the rights role id has now (none when it does not exist) and those it would get.
func (s *Store) roleAllowed(w http.ResponseWriter, r *http.Request, id uuid.UUID, wanted []string) bool {
	roles, err := s.Roles(r.Context())
	if err != nil {
		zap.L().Error("roleAllowed: roles", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return false
	}
	for _, role := range roles {
		if role.ID == id {
			wanted = append(wanted, role.Permissions...)
		}
	}
	return s.allowed(w, r, wanted)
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

// ListRiders answers every rider with their sign-in providers and roles.
//
//	@Id			ListRiders
//	@Summary	List the riders
//	@Description	Permission admin.users.list.
//	@Tags		Admin
//	@Security	Bearer
//	@Produce	json
//	@Success	200	{array}	Rider
//	@Router		/api/v1/admin/users [get]
//	@Failure	403	"Permission denied"
func (s *Store) ListRiders(w http.ResponseWriter, r *http.Request) {
	v, err := s.Riders(r.Context())
	respond(w, v, err)
}

// ListRoles answers the roles and their permissions.
//
//	@Id			ListRoles
//	@Summary	List the roles
//	@Description	Permission admin.roles.list.
//	@Tags		Admin
//	@Security	Bearer
//	@Produce	json
//	@Success	200	{array}	Role
//	@Router		/api/v1/admin/roles [get]
//	@Failure	403	"Permission denied"
func (s *Store) ListRoles(w http.ResponseWriter, r *http.Request) {
	v, err := s.Roles(r.Context())
	respond(w, v, err)
}

// ListPermissions answers every permission a role can grant.
//
//	@Id			ListPermissions
//	@Summary	List the permissions
//	@Description	Permission admin.roles.list.
//	@Tags		Admin
//	@Security	Bearer
//	@Produce	json
//	@Success	200	{array}	Permission
//	@Router		/api/v1/admin/permissions [get]
//	@Failure	403	"Permission denied"
func (s *Store) ListPermissions(w http.ResponseWriter, r *http.Request) {
	v, err := s.Permissions(r.Context())
	respond(w, v, err)
}

// RoleInput creates or renames a role and sets its permissions.
type RoleInput struct {
	Name        string   `json:"name" validate:"required"`
	Permissions []string `json:"permissions" validate:"required"`
}

// RoleID is the id of a saved role.
type RoleID struct {
	ID uuid.UUID `json:"id" validate:"required"`
}

// CreateRole adds a role.
//
//	@Id			CreateRole
//	@Summary	Create a role
//	@Description	Permission admin.roles.update.
//	@Tags		Admin
//	@Security	Bearer
//	@Accept		json
//	@Produce	json
//	@Param		role	body	RoleInput	true	"Name and permissions"
//	@Success	200	{object}	RoleID
//	@Failure	400	{string}	string	"role-name-invalid"
//	@Failure	409	{string}	string	"role-name-taken"
//	@Router		/api/v1/admin/roles [post]
//	@Failure	403	"Permission denied"
func (s *Store) CreateRole(w http.ResponseWriter, r *http.Request) {
	s.saveRole(w, r, uuid.Nil)
}

// UpdateRole renames a role and replaces its permissions. The superadmin role is read-only.
//
//	@Id			UpdateRole
//	@Summary	Change a role
//	@Description	Permission admin.roles.update.
//	@Tags		Admin
//	@Security	Bearer
//	@Accept		json
//	@Produce	json
//	@Param		id		path	string		true	"Role id"
//	@Param		role	body	RoleInput	true	"Name and permissions"
//	@Success	200	{object}	RoleID
//	@Failure	400	{string}	string	"role-name-invalid"
//	@Failure	404	"No such role, or the superadmin role"
//	@Failure	409	{string}	string	"role-name-taken"
//	@Router		/api/v1/admin/roles/{id} [put]
//	@Failure	403	"Permission denied"
func (s *Store) UpdateRole(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	s.saveRole(w, r, id)
}

func (s *Store) saveRole(w http.ResponseWriter, r *http.Request, id uuid.UUID) {
	var in RoleInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<14)).Decode(&in); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || len(in.Name) > 100 || strings.EqualFold(in.Name, SuperadminRole) {
		http.Error(w, "role-name-invalid", http.StatusBadRequest)
		return
	}
	if !s.roleAllowed(w, r, id, in.Permissions) {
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
		writeJSON(w, RoleID{ID: id})
	}
}

// RemoveRole deletes a role. The superadmin role cannot be deleted.
//
//	@Id			RemoveRole
//	@Summary	Delete a role
//	@Description	Permission admin.roles.update.
//	@Tags		Admin
//	@Security	Bearer
//	@Param		id	path	string	true	"Role id"
//	@Success	204
//	@Failure	404	"No such role, or the superadmin role"
//	@Router		/api/v1/admin/roles/{id} [delete]
//	@Failure	403	"Permission denied"
func (s *Store) RemoveRole(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	if !s.roleAllowed(w, r, id, nil) {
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

// RiderRolesInput lists the role names a rider gets.
type RiderRolesInput struct {
	Roles []string `json:"roles" validate:"required"`
}

// UpdateRiderRoles replaces a rider's roles. Granting or removing a role takes every right it gives.
//
//	@Id			UpdateRiderRoles
//	@Summary	Set a rider's roles
//	@Description	Permission admin.users.roles.update.
//	@Tags		Admin
//	@Security	Bearer
//	@Accept		json
//	@Param		id		path	string			true	"Rider id"
//	@Param		roles	body	RiderRolesInput	true	"Role names"
//	@Success	204
//	@Failure	409	"The last superadmin cannot lose the role"
//	@Router		/api/v1/admin/users/{id}/roles [put]
//	@Failure	403	"Permission denied"
func (s *Store) UpdateRiderRoles(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	var in RiderRolesInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<12)).Decode(&in); err != nil || in.Roles == nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	riders, err := s.Riders(r.Context())
	if err != nil {
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	roles, err := s.Roles(r.Context())
	if err != nil {
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	var current, changed []string
	for _, rider := range riders {
		if rider.ID == id {
			current = rider.Roles
		}
	}
	for _, role := range roles {
		if slices.Contains(current, role.Name) != slices.Contains(in.Roles, role.Name) {
			changed = append(changed, role.Permissions...)
		}
	}
	if !s.allowed(w, r, changed) {
		return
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

// BlockedInput says whether the rider is shut out.
type BlockedInput struct {
	Blocked bool `json:"blocked" validate:"required"`
}

// BlockRider shuts a rider out and ends their sessions, or lets them sign in again.
//
//	@Id			BlockRider
//	@Summary	Block or unblock a rider
//	@Description	Permission admin.users.block, and every right the rider has. Blocking ends their sessions.
//	@Tags		Admin
//	@Security	Bearer
//	@Accept		json
//	@Param		id		path	string			true	"Rider id"
//	@Param		blocked	body	BlockedInput	true	"Blocked or not"
//	@Success	204
//	@Failure	403	"Permission denied"
//	@Failure	404	"No such rider"
//	@Failure	409	{string}	string	"own-account or last-superadmin"
//	@Router		/api/v1/admin/users/{id}/blocked [put]
func (s *Store) BlockRider(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	var in BlockedInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&in); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	if me, _ := auth.UserID(r.Context()); me == id {
		http.Error(w, "own-account", http.StatusConflict)
		return
	}
	perms, err := s.UserPermissions(r.Context(), id)
	if err != nil {
		zap.L().Error("BlockRider: permissions", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	if !s.allowed(w, r, perms) {
		return
	}
	switch err := s.SetBlocked(r.Context(), id, in.Blocked); {
	case errors.Is(err, sql.ErrNoRows):
		w.WriteHeader(http.StatusNotFound)
	case errors.Is(err, ErrLastSuperadmin):
		http.Error(w, "last-superadmin", http.StatusConflict)
	case err != nil:
		zap.L().Error("SetBlocked", zap.Error(err))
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
