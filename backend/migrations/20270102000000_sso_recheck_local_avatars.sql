-- +goose Up
-- +goose StatementBegin
-- SSO sessions are checked again with the provider's refresh token, and end when it refuses.
ALTER TABLE "auth_identities" ADD COLUMN "checked_at" timestamptz NOT NULL DEFAULT (NOW());
ALTER TABLE "auth_identities" ADD COLUMN "sessions_revoked_at" timestamptz;

-- Pictures are stored here, not linked. A provider's one comes back, copied, at the next sign-in with it.
UPDATE "users" SET "avatar_url" = '' WHERE "avatar_url" LIKE 'http%';
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE "auth_identities" DROP COLUMN IF EXISTS "sessions_revoked_at";
ALTER TABLE "auth_identities" DROP COLUMN IF EXISTS "checked_at";
-- +goose StatementEnd
