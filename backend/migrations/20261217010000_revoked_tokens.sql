-- +goose Up
-- +goose StatementBegin

-- Signed-out JWTs (by jti), refused until they would have expired anyway.
CREATE TABLE "revoked_tokens"
(
    "jti"        uuid PRIMARY KEY NOT NULL,
    "expires_at" timestamptz      NOT NULL
);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

DROP TABLE IF EXISTS "revoked_tokens";

-- +goose StatementEnd
