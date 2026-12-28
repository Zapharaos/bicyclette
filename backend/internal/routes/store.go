package routes

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"fmt"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jmoiron/sqlx"
)

// Summary is a route as the list shows it, without its points.
type Summary struct {
	ID        uuid.UUID `db:"id" json:"id" validate:"required"`
	Name      string    `db:"name" json:"name" validate:"required"`
	CreatedAt time.Time `db:"created_at" json:"createdAt" validate:"required"`
	// Preview is about 100 [lat, lon] pairs along the track, to draw its outline.
	Preview Preview `db:"preview" json:"preview" validate:"required"`
	Stats
}

// Preview is a coarse [lat, lon] line, stored as JSON.
type Preview [][]float64

func (p *Preview) Scan(src any) error {
	b, ok := src.([]byte)
	if !ok {
		return fmt.Errorf("preview: unexpected %T", src)
	}
	return json.Unmarshal(b, p)
}

func (p Preview) Value() (driver.Value, error) {
	return json.Marshal(p)
}

// MakePreview keeps about n points of the track, always the first and the last.
func MakePreview(points []Point, n int) Preview {
	step := max(1, len(points)/n)
	out := Preview{}
	for i := 0; i < len(points); i += step {
		out = append(out, []float64{points[i].Lat, points[i].Lon})
	}
	if (len(points)-1)%step != 0 {
		last := points[len(points)-1]
		out = append(out, []float64{last.Lat, last.Lon})
	}
	return out
}

// Route is a route with its track.
type Route struct {
	Summary
	Points []Point `json:"points" validate:"required"`
	// Mine is false for a friend's route: it can be looked at and copied, not ridden or deleted.
	Mine bool `db:"mine" json:"mine" validate:"required"`
}

// Store keeps routes in Postgres and the rides being ridden in memory. Every call is scoped to one rider.
type Store struct {
	db   *sqlx.DB
	mu   sync.Mutex
	live map[uuid.UUID]liveEntry
}

func NewStore(db *sqlx.DB) *Store {
	return &Store{db: db, live: map[uuid.UUID]liveEntry{}}
}

const summaryColumns = `id, name, created_at, preview, distance_m, elevation_gain_m, elevation_loss_m, min_elevation_m, max_elevation_m, max_grade, duration_s, duration_estimated`

func (s *Store) List(ctx context.Context, userID uuid.UUID) ([]Summary, error) {
	v := []Summary{}
	// shortcut: the latest 1000 only, no paging (each has an outline of about 100 points); add paging if someone keeps more.
	err := s.db.SelectContext(ctx, &v, `SELECT `+summaryColumns+` FROM routes WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1000`, userID)
	return v, err
}

// Get answers one of the rider's routes or a friend's, sql.ErrNoRows when neither has it.
func (s *Store) Get(ctx context.Context, userID, id uuid.UUID) (Route, error) {
	var row struct {
		Summary
		Points []byte `db:"points"`
		Mine   bool   `db:"mine"`
	}
	if err := s.db.GetContext(ctx, &row, `SELECT `+summaryColumns+`, points, user_id = $2 AS mine FROM routes
		WHERE id = $1 AND (user_id = $2 OR are_friends(user_id, $2))`, id, userID); err != nil {
		return Route{}, err
	}
	r := Route{Summary: row.Summary, Mine: row.Mine}
	return r, json.Unmarshal(row.Points, &r.Points)
}

func (s *Store) Create(ctx context.Context, userID uuid.UUID, name string, points []Point, duration time.Duration) (Summary, error) {
	pts, err := json.Marshal(points)
	if err != nil {
		return Summary{}, err
	}
	st := ComputeStats(points, duration)
	var v Summary
	err = s.db.GetContext(ctx, &v, `INSERT INTO routes (user_id, name, distance_m, elevation_gain_m, elevation_loss_m, min_elevation_m, max_elevation_m, max_grade, duration_s, duration_estimated, points, preview)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING `+summaryColumns,
		userID, name, st.DistanceM, st.ElevationGainM, st.ElevationLossM, st.MinElevationM, st.MaxElevationM, st.MaxGrade, st.DurationS, st.DurationEstimated, pts, MakePreview(points, 100))
	return v, err
}

// Copy gives the rider their own copy of a friend's route, or the copy they already have.
// It answers sql.ErrNoRows when the route is not a friend's.
func (s *Store) Copy(ctx context.Context, userID, id uuid.UUID) (Summary, error) {
	var v Summary
	// A data-modifying CTE's rows are invisible to the rest of the statement, so both branches return the columns.
	err := s.db.GetContext(ctx, &v, `WITH src AS (
			SELECT * FROM routes WHERE id = $1 AND are_friends(user_id, $2)
		), existing AS (
			SELECT `+prefixed("r.", summaryColumns)+` FROM routes r, src
			WHERE r.user_id = $2 AND COALESCE(r.source_route_id, r.id) = COALESCE(src.source_route_id, src.id)
			LIMIT 1
		), copied AS (
			INSERT INTO routes (user_id, name, distance_m, elevation_gain_m, elevation_loss_m, min_elevation_m, max_elevation_m, max_grade, duration_s, duration_estimated, points, preview, source_route_id)
			SELECT $2, name, distance_m, elevation_gain_m, elevation_loss_m, min_elevation_m, max_elevation_m, max_grade, duration_s, duration_estimated, points, preview, COALESCE(source_route_id, id)
			FROM src WHERE NOT EXISTS (SELECT 1 FROM existing)
			RETURNING `+summaryColumns+`
		)
		SELECT * FROM existing UNION ALL SELECT * FROM copied`, id, userID)
	return v, err
}

// Delete answers sql.ErrNoRows when the rider has no such route.
func (s *Store) Delete(ctx context.Context, userID, id uuid.UUID) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM routes WHERE id = $1 AND user_id = $2`, id, userID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return sql.ErrNoRows
	}
	return nil
}
