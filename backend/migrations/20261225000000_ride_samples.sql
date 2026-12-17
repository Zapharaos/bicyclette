-- +goose Up
-- +goose StatementBegin

-- The ride second by second, [t, lat, lon, ele, distance, power, cadence, hr, part], for exports.
-- A ride paused and resumed another time has several parts; each can be exported on its own.
ALTER TABLE "rides" ADD COLUMN "samples" jsonb NOT NULL DEFAULT '[]';
ALTER TABLE "rides" ADD COLUMN "parts" integer NOT NULL DEFAULT 0;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE "rides" DROP COLUMN IF EXISTS "parts";
ALTER TABLE "rides" DROP COLUMN IF EXISTS "samples";
-- +goose StatementEnd
