package routes

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"fmt"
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
}

// Store keeps routes in Postgres. Every call is scoped to one rider.
type Store struct {
	db *sqlx.DB
}

func NewStore(db *sqlx.DB) *Store {
	return &Store{db: db}
}

const summaryColumns = `id, name, created_at, preview, distance_m, elevation_gain_m, elevation_loss_m, min_elevation_m, max_elevation_m, max_grade, duration_s, duration_estimated`

func (s *Store) List(ctx context.Context, userID uuid.UUID) ([]Summary, error) {
	v := []Summary{}
	err := s.db.SelectContext(ctx, &v, `SELECT `+summaryColumns+` FROM routes WHERE user_id = $1 ORDER BY created_at DESC`, userID)
	return v, err
}

// Get answers sql.ErrNoRows when the rider has no such route.
func (s *Store) Get(ctx context.Context, userID, id uuid.UUID) (Route, error) {
	var row struct {
		Summary
		Points []byte `db:"points"`
	}
	if err := s.db.GetContext(ctx, &row, `SELECT `+summaryColumns+`, points FROM routes WHERE id = $1 AND user_id = $2`, id, userID); err != nil {
		return Route{}, err
	}
	r := Route{Summary: row.Summary}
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
