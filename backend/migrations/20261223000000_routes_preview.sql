-- +goose Up
-- +goose StatementBegin

-- About 100 [lat, lon] pairs of the track, enough to draw the route's outline in the list.
ALTER TABLE "routes" ADD COLUMN "preview" jsonb NOT NULL DEFAULT '[]';

UPDATE "routes" r SET "preview" = (
    SELECT jsonb_agg(jsonb_build_array(p -> 'lat', p -> 'lon') ORDER BY i)
    FROM jsonb_array_elements(r.points) WITH ORDINALITY AS a(p, i)
    WHERE (i - 1) % GREATEST(1, jsonb_array_length(r.points) / 100) = 0 OR i = jsonb_array_length(r.points)
);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE "routes" DROP COLUMN "preview";
-- +goose StatementEnd
