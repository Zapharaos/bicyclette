-- +goose Up
-- +goose StatementBegin

-- A route imported from GPX. points holds the track as [{lat, lon, ele, dist}], dist in metres from the start.
CREATE TABLE "routes"
(
    "id"               uuid PRIMARY KEY NOT NULL DEFAULT (gen_random_uuid()),
    "user_id"          uuid             NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE,
    "name"             varchar(200)     NOT NULL,
    "distance_m"       double precision NOT NULL,
    "elevation_gain_m" double precision NOT NULL,
    "elevation_loss_m" double precision NOT NULL,
    "min_elevation_m"  double precision NOT NULL,
    "max_elevation_m"  double precision NOT NULL,
    "max_grade"        double precision NOT NULL,
    "points"           jsonb            NOT NULL,
    "created_at"       timestamptz      NOT NULL DEFAULT (NOW())
);

CREATE INDEX "routes_user_id_idx" ON "routes" ("user_id", "created_at" DESC);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS "routes";
-- +goose StatementEnd
