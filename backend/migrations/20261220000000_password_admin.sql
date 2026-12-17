-- +goose Up
-- +goose StatementBegin

-- Password sign-in. Only accounts with a hash can use it; nobody signs up with a password.
ALTER TABLE "users" ADD COLUMN "username" varchar(64);
CREATE UNIQUE INDEX "idx_users_username" ON "users" (LOWER("username"));
ALTER TABLE "users" ADD COLUMN "password_hash" text;
ALTER TABLE "users" ADD COLUMN "must_change_password" boolean NOT NULL DEFAULT false;

-- Default superadmin on every install: admin / admin (bcrypt, cost 12).
-- The password is public, so it must be changed at the first sign-in before anything else works.
WITH admin AS (
    INSERT INTO "users" ("display_name", "username", "password_hash", "must_change_password")
    VALUES ('Admin', 'admin', '$2a$12$GhqEYAEom6k.Bal/6gbW/Owa44Srx5ICxVh/nRxIm.uUFZfV7HGbK', true)
    ON CONFLICT DO NOTHING
    RETURNING "id"
)
INSERT INTO "user_roles" ("user_id", "role_id")
SELECT admin.id, r.id FROM admin, "roles" r WHERE r.name = 'superadmin';

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DELETE FROM "users" WHERE LOWER("username") = 'admin' AND NOT EXISTS (SELECT 1 FROM "auth_identities" i WHERE i.user_id = "users".id);
DROP INDEX IF EXISTS "idx_users_username";
ALTER TABLE "users" DROP COLUMN "must_change_password";
ALTER TABLE "users" DROP COLUMN "password_hash";
ALTER TABLE "users" DROP COLUMN "username";
-- +goose StatementEnd
