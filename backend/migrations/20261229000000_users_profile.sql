-- +goose Up
-- +goose StatementBegin
ALTER TABLE "users" ADD COLUMN "first_name" varchar(100) NOT NULL DEFAULT '';
ALTER TABLE "users" ADD COLUMN "last_name" varchar(100) NOT NULL DEFAULT '';
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE "users" DROP COLUMN IF EXISTS "last_name";
ALTER TABLE "users" DROP COLUMN IF EXISTS "first_name";
-- +goose StatementEnd
