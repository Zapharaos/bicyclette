package routes

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"github.com/Zapharaos/bicyclette/backend/internal/auth"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"go.uber.org/zap"
)

// maxGPX bounds an upload: a long day's track with timestamps and sensor data stays well under it.
const maxGPX = 20 << 20

// importSlots bounds the files read at once: each takes a core, and memory several times its size.
var importSlots = make(chan struct{}, 2)

// ListRoutes answers the rider's routes, newest first.
//
//	@Id			ListRoutes
//	@Summary	List my routes
//	@Tags		Routes
//	@Security	Session
//	@Produce	json
//	@Success	200	{array}	Summary
//	@Router		/api/v1/routes [get]
func (s *Store) ListRoutes(w http.ResponseWriter, r *http.Request) {
	userID, _ := auth.UserID(r.Context())
	v, err := s.List(r.Context(), userID)
	if err != nil {
		zap.L().Error("routes.List", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	writeJSON(w, v)
}

// ImportRoute reads a GPX file into a new route, named after the file's track or the file itself.
//
//	@Id			ImportRoute
//	@Summary	Import a GPX file
//	@Tags		Routes
//	@Security	Session
//	@Accept		multipart/form-data
//	@Produce	json
//	@Param		file	formData	file	true	"GPX file, up to 20 MB"
//	@Success	200	{object}	Summary
//	@Failure	400	{string}	string	"gpx-invalid, gpx-no-track or gpx-too-long"
//	@Router		/api/v1/routes [post]
func (s *Store) ImportRoute(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxGPX+1<<16)
	file, header, err := r.FormFile("file")
	if err != nil {
		http.Error(w, "gpx-invalid", http.StatusBadRequest)
		return
	}
	defer file.Close()
	select {
	case importSlots <- struct{}{}:
	case <-r.Context().Done(): // the client left, or the request timed out
		return
	}
	name, points, duration, err := ParseGPX(file)
	<-importSlots
	switch {
	case errors.Is(err, ErrNoTrack):
		http.Error(w, "gpx-no-track", http.StatusBadRequest)
		return
	case errors.Is(err, ErrTooLong):
		http.Error(w, "gpx-too-long", http.StatusBadRequest)
		return
	case err != nil:
		http.Error(w, "gpx-invalid", http.StatusBadRequest)
		return
	}
	if name == "" {
		name = strings.TrimSuffix(filepath.Base(header.Filename), filepath.Ext(header.Filename))
	}
	if name == "" || !utf8.ValidString(name) {
		name = "Untitled route"
	}
	if utf8.RuneCountInString(name) > 200 {
		name = string([]rune(name)[:200])
	}
	userID, _ := auth.UserID(r.Context())
	v, err := s.Create(r.Context(), userID, name, points, duration)
	if err != nil {
		zap.L().Error("routes.Create", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	writeJSON(w, v)
}

// GetRoute answers one of the rider's routes, or a friend's, with its track.
//
//	@Id			GetRoute
//	@Summary	Get a route with its track
//	@Tags		Routes
//	@Security	Session
//	@Produce	json
//	@Param		id	path	string	true	"Route id"
//	@Success	200	{object}	Route
//	@Failure	404	"No such route"
//	@Router		/api/v1/routes/{id} [get]
func (s *Store) GetRoute(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	userID, _ := auth.UserID(r.Context())
	v, err := s.Get(r.Context(), userID, id)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		w.WriteHeader(http.StatusNotFound)
	case err != nil:
		zap.L().Error("routes.Get", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
	default:
		writeJSON(w, v)
	}
}

// CopyRoute gives the rider their own copy of a friend's route, to ride it.
//
//	@Id			CopyRoute
//	@Summary	Copy a friend's route to my routes
//	@Tags		Routes
//	@Security	Session
//	@Produce	json
//	@Param		id	path	string	true	"Route id"
//	@Success	200	{object}	Summary
//	@Failure	404	"No such route among friends"
//	@Router		/api/v1/routes/{id}/copy [post]
func (s *Store) CopyRoute(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	userID, _ := auth.UserID(r.Context())
	v, err := s.Copy(r.Context(), userID, id)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		w.WriteHeader(http.StatusNotFound)
	case err != nil:
		zap.L().Error("routes.Copy", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
	default:
		writeJSON(w, v)
	}
}

// DeleteRoute removes one of the rider's routes.
//
//	@Id			DeleteRoute
//	@Summary	Delete a route
//	@Tags		Routes
//	@Security	Session
//	@Param		id	path	string	true	"Route id"
//	@Success	204
//	@Failure	404	"No such route"
//	@Router		/api/v1/routes/{id} [delete]
func (s *Store) DeleteRoute(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	userID, _ := auth.UserID(r.Context())
	switch err := s.Delete(r.Context(), userID, id); {
	case errors.Is(err, sql.ErrNoRows):
		w.WriteHeader(http.StatusNotFound)
	case err != nil:
		zap.L().Error("routes.Delete", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}
