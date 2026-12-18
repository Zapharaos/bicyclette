-- +goose Up
-- +goose StatementBegin

-- One row per friend request; two riders are friends once it is accepted, whoever asked.
CREATE TABLE "friendships"
(
    "user_id"    uuid        NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE,
    "friend_id"  uuid        NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE,
    "accepted"   boolean     NOT NULL DEFAULT false,
    "created_at" timestamptz NOT NULL DEFAULT (NOW()),
    PRIMARY KEY ("user_id", "friend_id"),
    CHECK ("user_id" <> "friend_id")
);

-- At most one row per pair, whichever direction it was sent in.
CREATE UNIQUE INDEX "friendships_pair_idx" ON "friendships" (LEAST("user_id", "friend_id"), GREATEST("user_id", "friend_id"));
CREATE INDEX "friendships_friend_id_idx" ON "friendships" ("friend_id");

-- are_friends lets any query share a row with a friend.
CREATE FUNCTION are_friends(a uuid, b uuid) RETURNS boolean
    LANGUAGE sql STABLE AS
$$
SELECT EXISTS (SELECT 1 FROM friendships
               WHERE accepted AND ((user_id = a AND friend_id = b) OR (user_id = b AND friend_id = a)))
$$;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP FUNCTION IF EXISTS are_friends(uuid, uuid);
DROP TABLE IF EXISTS "friendships";
-- +goose StatementEnd
