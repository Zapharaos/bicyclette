-- +goose Up
-- +goose StatementBegin

-- Roles and permissions, as in fihub. A role grants permissions; "*" grants all of them.
CREATE TABLE "permissions"
(
    "id"          uuid PRIMARY KEY    NOT NULL DEFAULT (gen_random_uuid()),
    "value"       varchar(100) UNIQUE NOT NULL,
    "description" varchar(255)        NOT NULL
);

CREATE TABLE "roles"
(
    "id"   uuid PRIMARY KEY    NOT NULL DEFAULT (gen_random_uuid()),
    "name" varchar(100) UNIQUE NOT NULL
);

CREATE TABLE "role_permissions"
(
    "role_id"       uuid NOT NULL REFERENCES "roles" ("id") ON DELETE CASCADE,
    "permission_id" uuid NOT NULL REFERENCES "permissions" ("id") ON DELETE CASCADE,
    PRIMARY KEY ("role_id", "permission_id")
);

CREATE TABLE "user_roles"
(
    "user_id" uuid NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE,
    "role_id" uuid NOT NULL REFERENCES "roles" ("id") ON DELETE CASCADE,
    PRIMARY KEY ("user_id", "role_id")
);

-- Instance settings changed from the admin panel (key / JSON value).
CREATE TABLE "app_settings"
(
    "key"        varchar(64) PRIMARY KEY NOT NULL,
    "value"      text                    NOT NULL,
    "updated_at" timestamptz             NOT NULL DEFAULT (NOW())
);

INSERT INTO "permissions" ("value", "description")
VALUES ('*', 'Everything (superadmin)'),
       ('admin.users.list', 'See the riders'),
       ('admin.users.roles.update', 'Change the roles of a rider'),
       ('admin.roles.list', 'See the roles and their permissions'),
       ('admin.roles.update', 'Create, change and delete roles'),
       ('admin.settings.update', 'Change sign-in and sign-up settings');

INSERT INTO "roles" ("name") VALUES ('superadmin'), ('admin');

INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r.id, p.id FROM "roles" r JOIN "permissions" p ON (r.name = 'superadmin' AND p.value = '*')
    OR (r.name = 'admin' AND p.value <> '*');

-- The first rider, who set this Bicyclette up, runs it.
INSERT INTO "user_roles" ("user_id", "role_id")
SELECT (SELECT id FROM "users" ORDER BY created_at LIMIT 1), id FROM "roles" WHERE name = 'superadmin'
    AND EXISTS (SELECT 1 FROM "users");

-- Default superadmin on every install: admin / admin (bcrypt, cost 12). Change the password from Settings.
WITH admin AS (
    INSERT INTO "users" ("display_name", "username", "password_hash")
    VALUES ('Admin', 'admin', '$2a$12$GhqEYAEom6k.Bal/6gbW/Owa44Srx5ICxVh/nRxIm.uUFZfV7HGbK')
    ON CONFLICT DO NOTHING
    RETURNING "id"
)
INSERT INTO "user_roles" ("user_id", "role_id")
SELECT admin.id, r.id FROM admin, "roles" r WHERE r.name = 'superadmin';

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DELETE FROM "users" WHERE LOWER("username") = 'admin' AND NOT EXISTS (SELECT 1 FROM "auth_identities" i WHERE i.user_id = "users".id);
DROP TABLE IF EXISTS "app_settings";
DROP TABLE IF EXISTS "user_roles";
DROP TABLE IF EXISTS "role_permissions";
DROP TABLE IF EXISTS "roles";
DROP TABLE IF EXISTS "permissions";
-- +goose StatementEnd
