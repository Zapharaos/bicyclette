-- +goose Up
-- +goose StatementBegin

-- A finished ride on a route. route_name is copied so the history survives the route's deletion.
CREATE TABLE "rides"
(
    "id"               uuid PRIMARY KEY NOT NULL DEFAULT (gen_random_uuid()),
    "user_id"          uuid             NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE,
    "route_id"         uuid             REFERENCES "routes" ("id") ON DELETE SET NULL,
    "route_name"       varchar(200)     NOT NULL,
    "started_at"       timestamptz      NOT NULL,
    "duration_s"       double precision NOT NULL,
    "distance_m"       double precision NOT NULL,
    "elevation_gain_m" double precision NOT NULL,
    "avg_speed_kmh"    double precision NOT NULL,
    "avg_power_w"      double precision NOT NULL,
    "max_power_w"      double precision NOT NULL,
    "avg_cadence_rpm"  double precision NOT NULL,
    "avg_hr_bpm"       double precision NOT NULL,
    "max_hr_bpm"       double precision NOT NULL,
    "completed"        boolean          NOT NULL
);

CREATE INDEX "rides_user_id_idx" ON "rides" ("user_id", "started_at" DESC);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS "rides";
-- +goose StatementEnd
