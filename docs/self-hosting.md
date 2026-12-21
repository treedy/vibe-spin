# Self-Hosting Vibe Spin

This guide covers deploying Vibe Spin with Docker and Docker Compose, configuring environment variables, running PostgreSQL migrations, setting up a reverse proxy with HTTPS, and enabling OIDC sign-in providers (Google, GitHub, Apple, Meta).

---

## Architecture Overview

A self-hosted Vibe Spin deployment consists of two services defined in [`docker-compose.yml`](../docker-compose.yml):

1. **`app`** — Multi-stage `node:24-alpine` container running as a non-root user (`vibespin`). The Hono server serves both the compiled backend API (`/api/*`) and the built React SPA (`./build`).
2. **`postgres`** — `postgres:17-alpine` database storing users, OIDC identities, sessions, and spin history in a persistent named volume (`postgres_data`). PostgreSQL is kept internal to the Compose network and is not exposed on the host by default.

---

## Quickstart (Docker Compose)

1. **Clone the repository and create `.env`:**

   ```bash
   git clone https://github.com/treedy/vibe-spin.git
   cd vibe-spin
   cp .env.example .env
   ```

2. **Edit `.env` for production:**

   ```dotenv
   NODE_ENV=production
   APP_PORT=3001
   APP_PUBLIC_URL=https://spin.example.com

   # Strong database password (avoid unencoded URL-reserved characters: @ : / ? # %)
   POSTGRES_USER=vibespin
   POSTGRES_PASSWORD=replace-with-strong-password
   POSTGRES_DB=vibespin

   # Generate with: openssl rand -hex 32
   AUTH_STATE_SECRET=replace-with-at-least-32-random-characters
   ```

3. **Build and start the services:**

   ```bash
   docker compose up -d --build
   ```

4. **Check service status and health:**

   ```bash
   docker compose ps
   curl -fsS http://localhost:3001/api/health
   ```

   A healthy response returns HTTP `200`:

   ```json
   {
     "status": "ok",
     "service": "vibe-spin-api",
     "database": "connected",
     "timestamp": "2026-01-01T00:00:00.000Z"
   }
   ```

---

## Standalone Docker Image

To build the image without Docker Compose:

```bash
docker build -f docker/Dockerfile -t vibe-spin:latest .
```

Or use the build helper script (tags `${name}:${version}` from `package.json`, or `IMAGE_TAG` if set):

```bash
./docker/build-image.sh
```

Run the image against an external PostgreSQL instance:

```bash
docker run -d --name vibespin \
  --restart unless-stopped \
  -p 3001:3001 \
  -e NODE_ENV=production \
  -e DATABASE_URL="postgres://vibespin:secret@db.internal:5432/vibespin" \
  -e AUTO_MIGRATE=true \
  -e APP_PUBLIC_URL="https://spin.example.com" \
  -e AUTH_STATE_SECRET="$(openssl rand -hex 32)" \
  vibe-spin:latest
```

---

## Environment Variable Reference

All variables are documented in [`.env.example`](../.env.example).

### Runtime & HTTP

| Variable       | Default (Compose) | Default (Server) | Description                                                                                      |
| -------------- | ----------------- | ---------------- | ------------------------------------------------------------------------------------------------ |
| `NODE_ENV`     | `production`      | `development`    | `development`, `production`, or `test`. Controls default `COOKIE_SECURE` and error logging.      |
| `HOST`         | `0.0.0.0`         | `0.0.0.0`        | Bind address inside the container.                                                               |
| `PORT`         | `3001`            | `3001`           | Internal HTTP port listened on by the Node/Hono server.                                          |
| `APP_BIND`     | `0.0.0.0`         | —                | Host bind IP for `docker-compose.yml` (set `127.0.0.1` behind a local reverse proxy).            |
| `APP_PORT`     | `3001`            | —                | Host port mapped to `PORT` in `docker-compose.yml`.                                              |
| `STATIC_DIR`   | `./build`         | unset            | Directory containing built frontend assets (`build/`). Relative paths resolve from `/app`.       |
| `AUTO_MIGRATE` | `true`            | `false`          | Automatically apply pending SQL migrations on server startup.                                    |
| `CORS_ORIGIN`  | unset             | unset            | Comma-separated allowed CORS origins for `/api/*`. Leave unset when SPA and API share an origin. |

### Database

| Variable                           | Default (Compose)       | Description                                                                       |
| ---------------------------------- | ----------------------- | --------------------------------------------------------------------------------- |
| `POSTGRES_USER`                    | `vibespin`              | Postgres superuser/role created by the bundled `postgres` service.                |
| `POSTGRES_PASSWORD`                | `vibespin`              | Postgres password (**change in production**).                                     |
| `POSTGRES_DB`                      | `vibespin`              | Postgres database name.                                                           |
| `DATABASE_URL`                     | Built from `POSTGRES_*` | Connection string for local dev (`pnpm dev:server`, `pnpm db:migrate`).           |
| `COMPOSE_DATABASE_URL`             | unset                   | Optional override in `docker-compose.yml` to point `app` at an external database. |
| `DATABASE_POOL_MAX`                | `10`                    | Maximum `pg` connection pool size.                                                |
| `DATABASE_POOL_IDLE_TIMEOUT_MS`    | `30000`                 | Idle client timeout in milliseconds.                                              |
| `DATABASE_CONNECTION_TIMEOUT_MS`   | `5000`                  | Connection acquisition timeout in milliseconds.                                   |
| `DATABASE_QUERY_TIMEOUT_MS`        | `5000`                  | Application query timeout in milliseconds (disabled for migration pool).          |
| `DATABASE_SSL`                     | `false`                 | Enable TLS for Postgres connections (recommended for remote/managed databases).   |
| `DATABASE_SSL_REJECT_UNAUTHORIZED` | `true`                  | Verify Postgres server TLS certificate when `DATABASE_SSL=true`.                  |

### Authentication & Sessions

| Variable                    | Default                     | Description                                                                                             |
| --------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------- |
| `APP_PUBLIC_URL`            | `http://localhost:3001`     | Public origin used to build OIDC callback URLs (`<APP_PUBLIC_URL>/api/auth/callback/<provider>`).       |
| `AUTH_SUCCESS_REDIRECT_URL` | `/`                         | Post-login redirect target (relative path or `http(s)` URL).                                            |
| `SESSION_COOKIE_NAME`       | `vibespin_session`          | Name of the HTTP-only session cookie.                                                                   |
| `SESSION_TTL_SECONDS`       | `2592000` (30 days)         | Session lifetime in seconds (minimum `60`).                                                             |
| `COOKIE_SECURE`             | `true` in `production`      | Sets the `Secure` flag on cookies. Keep `true` behind HTTPS; set `false` only for plain-HTTP LAN tests. |
| `COOKIE_SAME_SITE`          | `Lax`                       | `Lax`, `Strict`, or `None` (`None` requires `COOKIE_SECURE=true`).                                      |
| `AUTH_STATE_SECRET`         | Random per process if unset | At least 32 characters. Encrypts short-lived OAuth state/PKCE/nonce cookies. Set explicitly in prod.    |

---

## Database Migrations

SQL migrations live in `server/db/migrations/` (copied into `dist/server/db/migrations/` during build). The migration runner acquires a PostgreSQL advisory lock so concurrent startups are safe and verifies SHA-256 checksums in `schema_migrations`.

### Automatic Migrations (Default in Compose)

With `AUTO_MIGRATE=true`, pending migrations run before the HTTP server binds its port.

### Manual Migrations

If you prefer explicit migration steps (e.g. `AUTO_MIGRATE=false` in production):

- **Docker Compose (one-off container):**
  ```bash
  docker compose run --rm app node dist/server/db/migrate-cli.js
  ```
- **Docker Compose (running container):**
  ```bash
  docker compose exec app node dist/server/db/migrate-cli.js
  ```
- **Local development:**
  ```bash
  pnpm db:migrate
  ```
- **Local compiled build:**
  ```bash
  pnpm db:migrate:prod
  ```

---

## Reverse Proxy & HTTPS

In production, run Vibe Spin behind a TLS-terminating reverse proxy so cookies remain `Secure` and OIDC providers accept your callback URLs.

- Set `APP_PUBLIC_URL=https://spin.example.com` (no trailing slash needed; trailing slashes are trimmed automatically).
- Set `APP_BIND=127.0.0.1` in `.env` when running the reverse proxy on the same host so the container port is not exposed directly to the public network.
- Keep `NODE_ENV=production` and `COOKIE_SECURE=true` (the default in production).
- Set a persistent `AUTH_STATE_SECRET` (`openssl rand -hex 32`) so in-flight OAuth logins survive container restarts and work across replicas.
- If exposing only on localhost/LAN without HTTPS for testing, note that browsers allow `Secure` cookies on `http://localhost`, but plain HTTP on a LAN IP requires setting `COOKIE_SECURE=false` (not recommended for public deployments, and incompatible with Apple Sign In).

### Caddy Example

```caddyfile
spin.example.com {
  reverse_proxy 127.0.0.1:3001
}
```

### Nginx Example

```nginx
server {
  listen 443 ssl http2;
  server_name spin.example.com;

  # ssl_certificate / ssl_certificate_key managed by Certbot or your PKI

  location / {
    proxy_pass http://127.0.0.1:3001;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

---

## OIDC Provider Setup

Vibe Spin dynamically enables each provider whose environment variables are configured. Check active providers at `GET /api/auth/providers`.

All callback URLs follow the pattern:

```text
<APP_PUBLIC_URL>/api/auth/callback/<provider>
```

### Google

- **Callback URL:** `<APP_PUBLIC_URL>/api/auth/callback/google`
- **Scopes requested:** `openid email profile` (with PKCE `S256` and `nonce`)
- **Setup:**
  1. Open [Google Cloud Console → APIs & Services → Credentials](https://console.cloud.google.com/apis/credentials).
  2. Create an **OAuth 2.0 Client ID** of type **Web application**.
  3. Add `<APP_PUBLIC_URL>/api/auth/callback/google` under **Authorized redirect URIs**.
  4. Set in `.env`:
     ```dotenv
     OIDC_GOOGLE_CLIENT_ID=your-google-client-id.apps.googleusercontent.com
     OIDC_GOOGLE_CLIENT_SECRET=your-google-client-secret
     ```

### GitHub

- **Callback URL:** `<APP_PUBLIC_URL>/api/auth/callback/github`
- **Scopes requested:** `read:user user:email` (with PKCE `S256`)
- **Setup:**
  1. Open **GitHub Settings → Developer settings → OAuth Apps → New OAuth App**.
  2. Set **Homepage URL** to `<APP_PUBLIC_URL>`.
  3. Set **Authorization callback URL** to `<APP_PUBLIC_URL>/api/auth/callback/github`.
  4. Generate a Client Secret and set in `.env`:
     ```dotenv
     OIDC_GITHUB_CLIENT_ID=your-github-client-id
     OIDC_GITHUB_CLIENT_SECRET=your-github-client-secret
     ```

### Apple (Sign in with Apple)

- **Callback URL:** `<APP_PUBLIC_URL>/api/auth/callback/apple`
- **Scopes requested:** `openid name email` (`response_mode=form_post`, `nonce`)
- **Important HTTPS requirement:** Apple sends callbacks as a cross-site `POST` (`form_post`). Vibe Spin automatically sets `SameSite=None; Secure` on Apple's OAuth transaction cookie when `APP_PUBLIC_URL` uses `https://`, so **HTTPS is mandatory** for Sign in with Apple.
- **Setup:**
  1. In [Apple Developer Portal](https://developer.apple.com/account/resources/identifiers/list), create a **Services ID** (this is `OIDC_APPLE_CLIENT_ID`), enable **Sign in with Apple**, and add your domain and Return URL `<APP_PUBLIC_URL>/api/auth/callback/apple`.
  2. Create a **Key** with **Sign in with Apple** enabled, note the **Key ID** (`OIDC_APPLE_KEY_ID`) and **Team ID** (`OIDC_APPLE_TEAM_ID`), and download the `.p8` private key.
  3. Recommended configuration (Vibe Spin signs short-lived ES256 client secrets automatically; escaped `\n` sequences in `OIDC_APPLE_PRIVATE_KEY` are supported):
     ```dotenv
     OIDC_APPLE_CLIENT_ID=com.example.vibespin.web
     OIDC_APPLE_TEAM_ID=ABCDE12345
     OIDC_APPLE_KEY_ID=FGHIJ67890
     OIDC_APPLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----"
     ```
  4. Alternatively, you may supply a pre-generated static JWT via `OIDC_APPLE_CLIENT_SECRET` alongside `OIDC_APPLE_CLIENT_ID`.

### Meta / Facebook

- **Callback URL:** `<APP_PUBLIC_URL>/api/auth/callback/meta`
- **Scopes requested:** `openid email public_profile` (with PKCE `S256` and `nonce`)
- **Setup:**
  1. Open [Meta for Developers](https://developers.facebook.com/apps/), create or select an app, and add **Facebook Login**.
  2. Under **Facebook Login → Settings**, add `<APP_PUBLIC_URL>/api/auth/callback/meta` to **Valid OAuth Redirect URIs**.
  3. Copy the **App ID** and **App Secret** from **App Settings → Basic** and set in `.env`:
     ```dotenv
     OIDC_META_CLIENT_ID=your-meta-app-id
     OIDC_META_CLIENT_SECRET=your-meta-app-secret
     ```

---

## Operations

### Upgrading

```bash
git pull
docker compose up -d --build
```

Pending migrations run automatically on startup when `AUTO_MIGRATE=true`.

### Backup & Restore PostgreSQL

```bash
# Backup
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' > vibespin-backup.sql

# Restore (into a fresh database)
docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" "$POSTGRES_DB"' < vibespin-backup.sql
```

### Stopping & Resetting

```bash
# Stop containers (preserves database volume)
docker compose down

# Stop containers AND delete database volume (destructive!)
docker compose down -v
```
