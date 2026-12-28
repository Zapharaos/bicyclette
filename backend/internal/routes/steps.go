package routes

import (
	"database/sql"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/Zapharaos/bicyclette/backend/internal/auth"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"go.uber.org/zap"
)

// Step is a stretch of a ride ridden without a pause.
type Step struct {
	N         int       `json:"n" validate:"required"`
	Start     time.Time `json:"start" validate:"required"`
	End       time.Time `json:"end" validate:"required"`
	DistanceM float64   `json:"distanceM" validate:"required"`
	// MovingS is the riding time: one sample a second.
	MovingS float64 `json:"movingS" validate:"required"`
	// PauseBeforeS is the pause since the step before; 0 for the first.
	PauseBeforeS float64 `json:"pauseBeforeS" validate:"required"`
}

func (s Samples) steps() []Step {
	steps := []Step{}
	var begin []float64 // first sample of the step being read
	count := 0
	for i, smp := range s {
		if begin == nil {
			begin, count = smp, 0
		}
		count++
		if i+1 < len(s) && s[i+1][8] == smp[8] {
			continue
		}
		st := Step{N: int(smp[8]), Start: unix(begin[0]), End: unix(smp[0]), DistanceM: smp[4] - begin[4], MovingS: float64(count)}
		if len(steps) > 0 {
			st.PauseBeforeS = begin[0] - float64(steps[len(steps)-1].End.Unix())
		}
		steps = append(steps, st)
		begin = nil
	}
	return steps
}

// merge joins step n+1 into step n; the steps after it move down by one.
func (s Samples) merge(n int) {
	for _, smp := range s {
		if int(smp[8]) > n {
			smp[8]--
		}
	}
}

func unix(t float64) time.Time { return time.Unix(int64(t), 0).UTC() }

// ListSteps answers the steps of one of the rider's rides, with the pauses between them.
//
//	@Id			ListRideSteps
//	@Summary	The steps of a ride
//	@Tags		Rides
//	@Security	Session
//	@Produce	json
//	@Param		id	path	string	true	"Ride id"
//	@Success	200	{array}	Step
//	@Failure	404	"No such ride"
//	@Router		/api/v1/rides/{id}/steps [get]
func (s *Store) ListSteps(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	userID, _ := auth.UserID(r.Context())
	var samples Samples
	err = s.db.GetContext(r.Context(), &samples, `SELECT samples FROM rides WHERE id = $1 AND user_id = $2`, id, userID)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		w.WriteHeader(http.StatusNotFound)
	case err != nil:
		zap.L().Error("routes.ListSteps", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
	default:
		writeJSON(w, samples.steps())
	}
}

// MergeSteps joins step n and the one after it into one step, and answers the steps left.
//
//	@Id			MergeRideSteps
//	@Summary	Merge a step with the next one
//	@Tags		Rides
//	@Security	Session
//	@Produce	json
//	@Param		id	path	string	true	"Ride id"
//	@Param		n	path	int		true	"The step that takes in the next one"
//	@Success	200	{array}	Step
//	@Failure	404	"No such ride, or no step after n"
//	@Router		/api/v1/rides/{id}/steps/{n}/merge [post]
func (s *Store) MergeSteps(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	n, nerr := strconv.Atoi(chi.URLParam(r, "n"))
	if err != nil || nerr != nil || n < 1 {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	userID, _ := auth.UserID(r.Context())
	tx, err := s.db.BeginTxx(r.Context(), nil)
	if err != nil {
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	defer func() { _ = tx.Rollback() }()
	var samples Samples
	err = tx.GetContext(r.Context(), &samples, `SELECT samples FROM rides WHERE id = $1 AND user_id = $2 FOR UPDATE`, id, userID)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && n >= samples.parts()) {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	if err == nil {
		samples.merge(n)
		_, err = tx.ExecContext(r.Context(), `UPDATE rides SET samples = $1, parts = $2 WHERE id = $3`, samples, samples.parts(), id)
	}
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		zap.L().Error("routes.MergeSteps", zap.Error(err))
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	writeJSON(w, samples.steps())
}
