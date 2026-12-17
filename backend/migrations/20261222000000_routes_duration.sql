-- +goose Up
-- +goose StatementBegin

-- The time the GPX file plans (Komoot writes one), else our estimate: 20 km/h plus an hour per 600 m climbed.
ALTER TABLE "routes"
    ADD COLUMN "duration_s"         double precision NOT NULL DEFAULT 0,
    ADD COLUMN "duration_estimated" boolean          NOT NULL DEFAULT TRUE;

UPDATE "routes" SET "duration_s" = "distance_m" / 20000 * 3600 + "elevation_gain_m" / 600 * 3600;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE "routes" DROP COLUMN "duration_s", DROP COLUMN "duration_estimated";
-- +goose StatementEnd
