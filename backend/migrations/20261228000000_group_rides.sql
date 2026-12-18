-- +goose Up
-- +goose StatementBegin

-- A ride together on the host's route. Live positions stay in memory; finished rides are saved as usual.
CREATE TABLE "group_rides"
(
    "id"         uuid PRIMARY KEY NOT NULL DEFAULT (gen_random_uuid()),
    "host_id"    uuid             NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE,
    "route_id"   uuid             NOT NULL REFERENCES "routes" ("id") ON DELETE CASCADE,
    "start_at"   timestamptz,
    "created_at" timestamptz      NOT NULL DEFAULT (NOW())
);

-- The friends invited, and whether they joined.
CREATE TABLE "group_ride_riders"
(
    "group_ride_id" uuid    NOT NULL REFERENCES "group_rides" ("id") ON DELETE CASCADE,
    "user_id"       uuid    NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE,
    "joined"        boolean NOT NULL DEFAULT false,
    PRIMARY KEY ("group_ride_id", "user_id")
);

CREATE INDEX "group_ride_riders_user_id_idx" ON "group_ride_riders" ("user_id");

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS "group_ride_riders";
DROP TABLE IF EXISTS "group_rides";
-- +goose StatementEnd
