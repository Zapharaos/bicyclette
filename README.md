# Bicyclette

[![Release](https://img.shields.io/github/v/release/Zapharaos/bicyclette?sort=semver)](https://github.com/Zapharaos/bicyclette/releases)
[![Backend CI](https://github.com/Zapharaos/bicyclette/actions/workflows/backend.yml/badge.svg?branch=main)](https://github.com/Zapharaos/bicyclette/actions/workflows/backend.yml)
[![Frontend CI](https://github.com/Zapharaos/bicyclette/actions/workflows/frontend.yml/badge.svg?branch=main)](https://github.com/Zapharaos/bicyclette/actions/workflows/frontend.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

Ride real roads on your home trainer, alone or with friends. Bicyclette connects to a smart trainer, a heart-rate source and a cadence sensor over Bluetooth, plays a route you imported as GPX with the trainer following its slope, lets you race a friend's ghost or ride together live, and sends the ride to Strava when you are done.

![A route in Bicyclette: Mont Ventoux from Bédoin on a map, with its distance, climbing and estimated time](frontend/public/landing/route.png)

## Features

- **Ride real routes**: import any GPX; the trainer (FTMS) follows the slope while you shift virtual gears.
- **Live ride screen**: big numbers for power, cadence, heart rate and speed, readable from the saddle.
- **Second screen**: ride on the computer paired with your trainer and follow it live on your phone (iPhone included), with the gears, pause and end at hand.
- **Friends**: add friends with a code, see their rides, and copy the roads they rode.
- **Ghost races**: race your own or a friend's earlier ride on the same road, with the gap shown as you go.
- **Group rides**: invite friends to ride a road together; a shared countdown, then everyone live on the road and the profile.
- **Activities**: every ride kept, with its steps, and exportable as TCX.
- **Strava**: sign in with Strava and upload rides to it.
- **Accounts**: sign in with Strava, your own OIDC provider, or a password; roles and an admin panel for the instance owner.

![Riding a climb with a friend live beside you and another friend's ghost to chase](frontend/public/landing/ride-friends.png)

## Stack

| Part | Tech |
| --- | --- |
| [backend/](backend) | Go, chi, PostgreSQL 17, goose migrations, Swagger |
| [frontend/](frontend) | Angular 22, Tailwind CSS 4, Leaflet, Web Bluetooth |

In production the frontend container (a small Node server, `frontend/server.mjs`) serves the app and forwards `/api` to the backend, so the whole stack has one origin.

## Deploy

Bicyclette is self-hosted with Docker. Prebuilt images are published on GHCR (`ghcr.io/zapharaos/bicyclette-backend` and `bicyclette-frontend`), tagged `vX.Y.Z` for releases and `sha-<commit>` for every commit on `main`; nothing is built on your server.

**You need** a server with Docker and Compose v2, a domain, and a reverse proxy with HTTPS in front of the app (Web Bluetooth only works on a secure origin). For Strava sign-in and uploads, a Strava API application.

**What runs**: three containers from [deploy/compose.yml](deploy/compose.yml). Postgres on an internal network, the backend (which applies its database migrations on start), and the frontend, which serves the app and forwards `/api` to the backend on a single port (`8080` by default). Point your reverse proxy at that port.

**Install**:

```sh
git clone https://github.com/Zapharaos/bicyclette.git
cd bicyclette/deploy
cp .env.example .env && chmod 600 .env
openssl rand -base64 48   # run it once per secret in .env
```

Fill in `.env`: public URL, Postgres password, the two secret keys, Strava client ID and secret, and the version to run. Then:

```sh
./deploy.sh v0.1.0
```

**Update** with `./deploy.sh <new version>`. Each run dumps the database to `deploy/backups/` first (the last 20 are kept). **Roll back** with `./deploy.sh rollback`, and `./deploy.sh restore <dump>` if the bad version changed the database.

Back up `BICYCLETTE_AUTH_TOKEN_ENCRYPTION_KEY` outside the server: without it the stored Strava and SSO tokens cannot be read.

The full guide (configuration, host-specific overrides, private images) is in [deploy/README.md](deploy/README.md).

## Run it locally

You need Go, Node and Docker.

1. Start Postgres:

   ```sh
   cd backend
   cp .env.example .env
   docker compose up -d postgres
   ```

2. Start the backend on port 3000 (migrations run on start):

   ```sh
   cd backend
   go run .
   ```

3. Start the frontend on port 4200 (it proxies `/api` to the backend):

   ```sh
   cd frontend
   npm install
   npm start
   ```

4. Open http://localhost:4200.

Configuration lives in [backend/config/config.yaml](backend/config/config.yaml). Any key can be overridden with a `BICYCLETTE_` environment variable, for example `BICYCLETTE_AUTH_STRAVA_CLIENT_ID`. To sign in with Strava, create an API application at https://www.strava.com/settings/api and set its client ID and secret. Change `auth.jwt_signing_key` and `auth.token_encryption_key` before running anywhere other than your machine.

Web Bluetooth works in Chromium-based browsers (Chrome, Edge) on a secure origin; `localhost` counts.

## Development

- Backend: `make test`, `make swagger` (regenerates `docs/swagger.yaml` and the Angular API client), `make help` for the rest.
- Frontend: `npm test`, `npm run lint`.

## License

Bicyclette is released under the [MIT License](LICENSE).
