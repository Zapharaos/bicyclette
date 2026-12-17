-- +goose Up
-- +goose StatementBegin

-- OIDC accounts are matched by verified email; Strava gives none.
ALTER TABLE "users" ADD COLUMN "email" varchar(255);
CREATE UNIQUE INDEX "idx_users_email" ON "users" (LOWER("email"));

-- Only Strava identities carry provider tokens (for ride upload).
ALTER TABLE "auth_identities" ALTER COLUMN "access_token" DROP NOT NULL;
ALTER TABLE "auth_identities" ALTER COLUMN "refresh_token" DROP NOT NULL;
ALTER TABLE "auth_identities" ALTER COLUMN "token_expires_at" DROP NOT NULL;

-- One identity per provider and user.
CREATE UNIQUE INDEX "idx_auth_identities_user_provider" ON "auth_identities" ("user_id", "provider");

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

DROP INDEX IF EXISTS "idx_auth_identities_user_provider";
DELETE FROM "auth_identities" WHERE "access_token" IS NULL;
ALTER TABLE "auth_identities" ALTER COLUMN "token_expires_at" SET NOT NULL;
ALTER TABLE "auth_identities" ALTER COLUMN "refresh_token" SET NOT NULL;
ALTER TABLE "auth_identities" ALTER COLUMN "access_token" SET NOT NULL;
DROP INDEX IF EXISTS "idx_users_email";
ALTER TABLE "users" DROP COLUMN "email";

-- +goose StatementEnd
