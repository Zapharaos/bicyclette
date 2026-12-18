-- +goose Up
-- +goose StatementBegin

-- A route copied from a friend keeps where it came from: rides on the copy and on the original
-- are on the same road, so they can race each other as ghosts. It always names the first original.
ALTER TABLE "routes" ADD COLUMN "source_route_id" uuid REFERENCES "routes" ("id") ON DELETE SET NULL;
CREATE INDEX "routes_source_route_id_idx" ON "routes" ("source_route_id");

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE "routes" DROP COLUMN IF EXISTS "source_route_id";
-- +goose StatementEnd
