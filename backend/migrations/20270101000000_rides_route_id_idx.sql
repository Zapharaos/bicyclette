-- +goose Up
-- +goose StatementBegin
-- The ghosts of a route, and deleting one (ON DELETE SET NULL), look rides up by route.
CREATE INDEX "rides_route_id_idx" ON "rides" ("route_id");
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP INDEX IF EXISTS "rides_route_id_idx";
-- +goose StatementEnd
