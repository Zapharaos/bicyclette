# Plan: my statistics (rider view)

A page where a signed-in rider sees their own totals and trends. Riders only see their own data. This is not an admin view.

## What already exists

- The `rides` table already stores everything per ride: `user_id`, `started_at`, `duration_s`, `distance_m`, `elevation_gain_m`, `avg_speed_kmh`, power, cadence, HR and `completed`. It has an index on `(user_id, started_at DESC)`.
- `ListRides` (`backend/internal/routes/rides.go`) already scopes rides to `auth.UserID`.
- The Activities page (`/rides`) lists the rides one by one.

So the plan needs **no migration and no new table**. Every number below is an aggregate over `rides`.

## Scope (v1)

1. **Totals:** ride count, distance, moving time, elevation gain and completed-route count, for all time and for a chosen period (this week, month or year).
2. **Per-period series:** distance, time and elevation per week (or month) over the last 12 periods, drawn as a bar chart.
3. **Bests:** longest ride, most elevation, highest average power and highest average speed. Each one links to its ride.
4. **Per route:** times each route was ridden, plus the best time on each. This reuses the `routeId` filter idea.

Out of v1: power curves or FTP from samples, comparing riders or leaderboards, goals, and streaks. Each needs either sample-level analysis or a product decision.

## Backend

- Add one endpoint, `GET /api/v1/rides/stats?period=week|month&from=&to=`, in `backend/internal/routes/stats.go`.
  - It is registered next to `/rides` in `router.go`, so it sits behind the same auth middleware.
  - It always filters by `user_id = auth.UserID(ctx)` and never takes a user id parameter.
  - It runs three queries:
    - totals: `SELECT count(*), sum(distance_m), …`
    - series: `date_trunc($period, started_at AT TIME ZONE $tz)` (Postgres weeks start on Monday, which is what we want) with `GROUP BY`
    - bests: `ORDER BY … LIMIT 1` per metric, or a single `DISTINCT ON`
  - Week and month boundaries depend on the rider's time zone. Pass the browser's IANA zone as `tz` and validate it with `time.LoadLocation`.
- Write a response type `RideStats` with swag annotations, then regenerate the OpenAPI spec and the Angular client in `core/api` the way the existing models are generated.
- Tests: a table test on the bucket and period parsing, plus one store test showing that one rider can't see another rider's rides.

## Frontend

- Add a "Statistics" tab on the Activities page (`pages/rides/rides.ts`), next to the ride list. Put the tab content in `pages/rides/ride-stats.ts`. No new route or nav link.
- The page has a period switcher, KPI tiles for the totals, one bar chart for the series, a bests list and a per-route table.
- For the chart, use plain SVG or whatever chart library is already installed, if any. Don't add a dependency for a single bar chart.
- Follow the existing design (Impeccable/DESIGN.md) for the tiles and the chart.

## Steps

1. `stats.go`: queries, handler and tests.
2. Route plus swag annotations, then regenerate the API client.
3. Statistics tab on Activities.
4. Empty state for riders with no rides yet.
5. Manual check in the preview with a seeded rider.

## Decided

- Statistics is a tab on Activities, not a separate page.
- Weeks always start on Monday. There is no setting for it.
- Rides that weren't completed count in distance, time, elevation and ride-count totals. They are left out of the per-route best time and the completed-routes count.
