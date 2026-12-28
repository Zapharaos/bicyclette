# Self-hosting Bicyclette

Prebuilt images are published on GHCR (GitHub Container Registry). Nothing is built on your server: it runs fixed tags.

| Image | Content |
|---|---|
| `ghcr.io/zapharaos/bicyclette-backend` | Backend (API); applies the database migrations of its version on start |
| `ghcr.io/zapharaos/bicyclette-frontend` | Web app (small Node server), also forwards `/api` to the backend |

Tags: `vX.Y.Z` for releases, `sha-<commit>` for every commit on `main`. There is no `latest`: always pin a version.

## Install

Requirements: Docker with Compose v2, and a reverse proxy with HTTPS in front of the app (Web Bluetooth, which talks to the trainer, only works on a secure origin).

```sh
git clone https://github.com/Zapharaos/bicyclette.git
cd bicyclette/deploy
cp .env.example .env && chmod 600 .env
openssl rand -base64 48   # for POSTGRES_PASSWORD, BICYCLETTE_AUTH_JWT_SIGNING_KEY, BICYCLETTE_AUTH_TOKEN_ENCRYPTION_KEY
```

Fill in `.env` (public URL, secrets, Strava app, version), then:

```sh
./deploy.sh <version>   # a release tag, see the GitHub releases
```

The app listens on `127.0.0.1:BICYCLETTE_PORT` (default port `8080`). Point your reverse proxy to it.
If the proxy runs on another machine, or in a container that goes through the host, set `BICYCLETTE_BIND` to a private
address of the host that only the proxy can reach. Do not open the port to the internet: whoever reaches it directly can
fake their address and get around the sign-in rate limit.

The backend refuses to start in production with a missing, placeholder or too short secret: it names the setting to fix in its logs (`docker compose logs backend`).

**Back up `BICYCLETTE_AUTH_TOKEN_ENCRYPTION_KEY` outside the server.** Without it the stored Strava and SSO tokens cannot be read, even from a backup.

## How it starts

1. `postgres` starts and becomes healthy.
2. `backend` applies the pending migrations of its version, then serves the API.
3. `frontend` starts once `backend` is healthy, and serves the whole app (`/api` included) on one port.

## Update

```sh
./deploy.sh v0.4.2           # same tag for backend and frontend
./deploy.sh v0.4.2 v0.4.1    # different frontend tag
```

Each run first dumps the database to `backups/` (the last 20 are kept, readable by you only) and stops if the dump fails. It then records the current tags, then pulls and restarts.

## Roll back

```sh
./deploy.sh rollback                                        # previous tags
./deploy.sh restore backups/bicyclette-...-v0.4.1.sql.gz    # if the bad version migrated the database
```

Migrations are not reverted automatically: restore the dump taken right before the bad deployment.

## Configuration

- Everything in [backend/config/config.yaml](../backend/config/config.yaml) can be overridden from `.env` with the `BICYCLETTE_` prefix
  (e.g. `BICYCLETTE_LOGGER_LEVEL=info`). You never need to edit the YAML file.
- Strava: create an API application at https://www.strava.com/settings/api, set its Authorization Callback Domain to the host
  of `BICYCLETTE_PUBLIC_URL`, and put its client ID and secret in `.env`. The callback is `<BICYCLETTE_PUBLIC_URL>/api/v1/auth/strava/callback`.
- Single sign-on (OIDC) and sign-up rules are set from the admin panel, or with the `BICYCLETTE_AUTH_*` keys.
  With the `offline_access` scope, someone removed at the provider loses their session within 15 minutes; the provider must
  allow it for this client, with refresh tokens that last as long as a session should (30 days here). Without it, an SSO session
  lasts 7 days (`BICYCLETTE_AUTH_OIDC_SESSION_TTL`). Someone who also set a password or linked Strava still gets in that way:
  block them in the admin panel.
- `postgres` is pinned to a major version. Upgrading Postgres to a new major needs a dump and a restore.
  If you run an image auto-updater, exclude this stack: the tag in `.env` is the source of truth.

## Host-specific settings

`docker compose` automatically merges a `compose.override.yml` placed next to `compose.yml`. It is ignored by git:
put there what only concerns your server (reverse proxy labels and networks, no published port...). Example:

```yaml
services:
  frontend:
    ports: !reset []          # reached through the reverse proxy network only
    networks: [proxy]
networks:
  proxy:
    external: true
```

## Private images

Only needed if you publish the images from a private fork: create a GitHub token (classic) with the `read:packages`
scope only, then `docker login ghcr.io -u <github-user>` with the token as password, and set `GHCR_OWNER` in `.env`.
