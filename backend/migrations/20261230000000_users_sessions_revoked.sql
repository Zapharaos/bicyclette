-- +goose Up
-- +goose StatementBegin
-- A password change refuses the JWTs issued before it, except the one that made the change.
ALTER TABLE "users" ADD COLUMN "sessions_revoked_at" timestamptz;
ALTER TABLE "users" ADD COLUMN "kept_session" uuid;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE "users" DROP COLUMN IF EXISTS "kept_session";
ALTER TABLE "users" DROP COLUMN IF EXISTS "sessions_revoked_at";
-- +goose StatementEnd
