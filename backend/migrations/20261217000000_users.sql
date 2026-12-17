-- +goose Up
-- +goose StatementBegin

CREATE TABLE "users"
(
    "id"            uuid PRIMARY KEY NOT NULL DEFAULT (gen_random_uuid()),
    "display_name"  varchar(255)     NOT NULL,
    "avatar_url"    text             NOT NULL DEFAULT '',
    -- Password sign-in, only for accounts that have a hash (bcrypt); nobody signs up with one.
    "username"             varchar(64),
    "password_hash"        text,
    -- The password is a known default and must be replaced before anything else.
    "must_change_password" boolean   NOT NULL DEFAULT false,
    "created_at"    timestamptz      NOT NULL DEFAULT (NOW()),
    "last_login_at" timestamptz      NOT NULL DEFAULT (NOW())
);

-- Links a user to an external account (Strava athlete, later other providers).
-- Provider tokens are stored encrypted (AES-GCM, auth.token_encryption_key):
-- the Strava ones are needed again to upload rides.
CREATE UNIQUE INDEX "idx_users_username" ON "users" (LOWER("username"));

CREATE TABLE "auth_identities"
(
    "user_id"          uuid         NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE,
    "provider"         varchar(64)  NOT NULL,
    "subject"          varchar(255) NOT NULL,
    "access_token"     bytea        NOT NULL,
    "refresh_token"    bytea        NOT NULL,
    "token_expires_at" timestamptz  NOT NULL,
    "scope"            text         NOT NULL DEFAULT '',
    "created_at"       timestamptz  NOT NULL DEFAULT (NOW()),
    PRIMARY KEY ("provider", "subject")
);

CREATE INDEX "idx_auth_identities_user_id" ON "auth_identities" ("user_id");

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

DROP TABLE IF EXISTS "auth_identities";
DROP TABLE IF EXISTS "users";

-- +goose StatementEnd
