-- +goose Up
-- +goose StatementBegin
-- A blocked rider can no longer sign in, and their open sessions are refused.
ALTER TABLE "users" ADD COLUMN "blocked" boolean NOT NULL DEFAULT false;

INSERT INTO "permissions" ("value", "description") VALUES ('admin.users.block', 'Block and unblock a rider');
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r.id, p.id FROM "roles" r, "permissions" p WHERE r.name = 'admin' AND p.value = 'admin.users.block';
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DELETE FROM "permissions" WHERE "value" = 'admin.users.block';
ALTER TABLE "users" DROP COLUMN IF EXISTS "blocked";
-- +goose StatementEnd
