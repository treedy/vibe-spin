# 🎡 Vibe Spin

> A game-show style decision wheel — customise, spin, and let fate decide.

Vibe Spin is an interactive, browser-based spinning wheel app built for fun and indecision. Create named wheel presets with fully customisable segments (label, weight, colour), spin with satisfying physics-based animation, share your wheel via URL, and track every result in the built-in spin history. Run it purely in the browser or self-host the full stack with the Node.js/Hono backend, PostgreSQL persistence, and optional OIDC sign-in (Google, GitHub, Apple, Meta).

---

## Features

- **Multiple named wheels** — create, rename, duplicate, and switch between as many wheels as you like
- **Customisable segments** — set each segment's label, colour, and probability weight; percentages sync automatically
- **Custom colour palettes** — save and apply your own palettes across wheels
- **Physics-based spin** — three-phase animation (ramp-up → coast → ramp-down) with configurable duration
- **Spin history** — every result is logged and viewable in the history drawer
- **Shareable URLs** — encode the entire wheel state in a query parameter and share a link
- **Audio & celebration effects** — ticker clicks and winner fanfare (toggle in Settings)
- **Keyboard shortcut** — press <kbd>Space</kbd> to spin without touching the mouse
- **Predefined templates** — load curated wheel presets (e.g. "Team Lunch", "Truth or Dare") in one click
- **Settings persistence** — all preferences are saved to `localStorage` automatically
- **Self-hosted backend & OIDC auth** — optional PostgreSQL-backed API server with Google, GitHub, Apple, and Meta sign-in (see [docs/authentication.md](docs/authentication.md))

---

## Tech Stack

| Layer           | Technology                       |
| --------------- | -------------------------------- |
| Frontend        | React 19 + TypeScript            |
| Backend         | Node.js 24 + Hono + PostgreSQL   |
| Build tool      | Vite 7 + TypeScript (`NodeNext`) |
| Animations      | Framer Motion 12                 |
| Icons           | Lucide React                     |
| Unit tests      | Vitest 4                         |
| E2E tests       | Playwright                       |
| Linter          | ESLint 9 + TypeScript ESLint     |
| Formatter       | Prettier                         |
| Package manager | pnpm 10                          |

---

## Self-Hosting with Docker Compose

The fastest way to run the full self-hosted Vibe Spin stack (frontend SPA + Node/Hono API + PostgreSQL) is Docker Compose.

### Quickstart

1. Copy the example environment file and configure your secrets:

   ```bash
   cp .env.example .env
   ```

   Update at minimum:
   - `POSTGRES_PASSWORD` — strong database password
   - `AUTH_STATE_SECRET` — at least 32 random characters (e.g. `openssl rand -hex 32`)
   - `APP_PUBLIC_URL` — public URL where users access Vibe Spin (e.g. `https://spin.example.com`)
   - `NODE_ENV=production` (already the default in `docker-compose.yml`)

2. Build and start the stack:

   ```bash
   docker compose up -d --build
   ```

   On startup, the `app` service waits for PostgreSQL to become healthy, automatically runs pending SQL migrations (`AUTO_MIGRATE=true`), and serves both the built SPA (`./build`) and `/api/*` endpoints on port `3001` (or `APP_PORT`).

3. Verify the deployment:

   ```bash
   curl http://localhost:3001/api/health
   # {"status":"ok","service":"vibe-spin-api","database":"connected",...}
   ```

### Standalone Docker Image

Build the multi-stage production image directly from the repository root:

```bash
docker build -f docker/Dockerfile -t vibe-spin:latest .
# or use the helper script:
./docker/build-image.sh
```

Run it against an existing PostgreSQL database:

```bash
docker run --rm -p 3001:3001 \
  -e DATABASE_URL="postgres://user:pass@host:5432/vibespin" \
  -e AUTO_MIGRATE=true \
  -e AUTH_STATE_SECRET="$(openssl rand -hex 32)" \
  -e APP_PUBLIC_URL="https://spin.example.com" \
  vibe-spin:latest
```

### Database Migrations

Migrations in `server/db/migrations/` are tracked in `schema_migrations` with SHA-256 checksums and protected by a PostgreSQL advisory lock.

- **Automatic on startup** (default in Docker Compose): set `AUTO_MIGRATE=true`.
- **Manual with Docker Compose**:
  ```bash
  # One-off container (works before `app` is started or when AUTO_MIGRATE=false)
  docker compose run --rm app node dist/server/db/migrate-cli.js
  # Or inside a running `app` container
  docker compose exec app node dist/server/db/migrate-cli.js
  ```
- **Manual locally**:
  ```bash
  pnpm db:migrate        # development (runs TypeScript directly via tsx)
  pnpm db:migrate:prod   # production (runs compiled dist/server/db/migrate-cli.js)
  ```

### OIDC Authentication Callback URLs

All OIDC providers are optional — leave a provider's variables unset to keep it disabled. Register the following callback URLs with your chosen providers, replacing `<APP_PUBLIC_URL>` with your configured `APP_PUBLIC_URL` (for example `https://spin.example.com`):

| Provider | Callback URL                                | Required Env Vars                                                                                                            |
| -------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Google   | `<APP_PUBLIC_URL>/api/auth/callback/google` | `OIDC_GOOGLE_CLIENT_ID`, `OIDC_GOOGLE_CLIENT_SECRET`                                                                         |
| GitHub   | `<APP_PUBLIC_URL>/api/auth/callback/github` | `OIDC_GITHUB_CLIENT_ID`, `OIDC_GITHUB_CLIENT_SECRET`                                                                         |
| Apple    | `<APP_PUBLIC_URL>/api/auth/callback/apple`  | `OIDC_APPLE_CLIENT_ID` + (`OIDC_APPLE_TEAM_ID`, `OIDC_APPLE_KEY_ID`, `OIDC_APPLE_PRIVATE_KEY`) or `OIDC_APPLE_CLIENT_SECRET` |
| Meta     | `<APP_PUBLIC_URL>/api/auth/callback/meta`   | `OIDC_META_CLIENT_ID`, `OIDC_META_CLIENT_SECRET`                                                                             |

> **HTTPS & Reverse Proxy:** Always terminate TLS in front of Vibe Spin (e.g. Caddy, Nginx, Traefik) in production and set `APP_PUBLIC_URL=https://...`. Sign in with Apple uses cross-site `form_post` callbacks and strictly requires HTTPS.

For full environment variable tables, reverse proxy configurations, step-by-step OIDC setup, and backup/upgrade procedures, see the **[Self-Hosting Guide](docs/self-hosting.md)**.

---

## Local Development

### Prerequisites

- **Node.js** ≥ 20 (Node 24 recommended)
- **pnpm** ≥ 9 (`corepack enable`)
- **PostgreSQL** ≥ 15 (optional, only required when running the backend server locally)

### Installation

```bash
git clone https://github.com/treedy/vibe-spin.git
cd vibe-spin
pnpm install
```

### Frontend Dev Server

Start the Vite dev server with hot-module replacement:

```bash
pnpm dev
```

The app is served at `http://localhost:5173` by default and proxies `/api` requests to `http://localhost:3001` (configurable via `API_PROXY_TARGET`).

### Backend Dev Server (Optional)

1. Start a local PostgreSQL instance reachable on `localhost:5432` (note: `docker-compose.yml` keeps Postgres internal-only for production hardening) and configure `.env` from `.env.example`:
   ```bash
   docker run -d --name vibespin-dev-postgres \
     -e POSTGRES_USER=vibespin \
     -e POSTGRES_PASSWORD=vibespin \
     -e POSTGRES_DB=vibespin \
     -p 127.0.0.1:5432:5432 \
     postgres:17-alpine
   cp .env.example .env
   ```
2. Run database migrations:
   ```bash
   pnpm db:migrate
   ```
3. Start the Hono API server with watch reload:
   ```bash
   pnpm dev:server
   ```

---

## Build

Compile TypeScript, build the frontend SPA to `build/`, and compile the backend server (plus SQL migrations) to `dist/server/`:

```bash
pnpm run build
```

Individual build targets:

```bash
pnpm run build:client   # frontend -> build/
pnpm run build:server   # backend  -> dist/server/
```

Preview the compiled frontend locally:

```bash
pnpm preview
```

Start the compiled backend server locally (add `STATIC_DIR=./build` to serve the SPA too):

```bash
STATIC_DIR=./build pnpm start:server
```

---

## Testing

### Unit tests (Vitest)

```bash
pnpm test:unit
```

Runs all client (`src/`) and server (`server/`) Vitest unit tests once.

### End-to-end tests (Playwright)

```bash
pnpm test:e2e
```

Runs the full Playwright suite from `tests/`.

### Run all tests

```bash
pnpm test
```

Executes unit tests and e2e tests sequentially via `scripts/run-tests.js`.

---

## Linting & Formatting

```bash
pnpm lint
```

Runs ESLint over `src/**/*.{ts,tsx}` and `server/**/*.ts` with zero allowed warnings.

To auto-format all files with Prettier:

```bash
pnpm format
```

---

## Project Structure

```
vibe-spin/
├── docker/
│   ├── Dockerfile              # Multi-stage Node 24 production image (SPA + API)
│   └── build-image.sh          # Helper script to build the Docker image
├── docs/
│   ├── authentication.md       # OIDC provider & authentication setup guide
│   ├── renovate.md             # Renovate dependency automation & onboarding guide
│   ├── self-hosting.md         # Self-hosting, reverse proxy, and Docker guide
│   └── plans/                  # Design documents and planning notes
├── scripts/
│   ├── copy-server-assets.mjs  # Copies server package.json & SQL migrations into dist/server
│   └── run-tests.js            # Sequential unit + E2E test runner
├── server/
│   ├── auth/                   # OIDC providers, sessions, encrypted OAuth state, middleware
│   ├── db/
│   │   ├── migrations/         # Ordered SQL migrations
│   │   ├── migrate.ts          # Advisory-locked SQL migration runner
│   │   ├── migrate-cli.ts      # CLI entry point (`pnpm db:migrate` / `db:migrate:prod`)
│   │   └── pool.ts             # PostgreSQL connection pool and health probe
│   ├── routes/                 # Hono API route modules (/api/health, /api/auth, ...)
│   ├── app.ts                  # Hono app assembly (API routes + static SPA serving)
│   ├── config.ts               # Environment variable loading and validation
│   └── index.ts                # HTTP server entrypoint with graceful shutdown
├── src/
│   ├── components/             # React UI components
│   ├── data/                   # Built-in colour palettes and wheel templates
│   ├── hooks/                  # React state hooks
│   ├── utils/                  # Pure utility functions
│   ├── App.tsx                 # Root component and orchestration
│   └── styles.css              # Global CSS (neon-cyberpunk theme)
├── tests/                      # Playwright e2e test specs
├── docker-compose.yml          # Full-stack Compose definition (app + Postgres)
├── .env.example                # Documented environment variable template
├── index.html                  # Vite HTML entry point
├── vite.config.ts
├── tsconfig.server.json
├── playwright.config.ts
├── renovate.json               # Renovate bot dependency update rules
└── package.json
```

---

## Contributing

1. **Fork** the repository and create a feature branch:
   ```bash
   git checkout -b feat/my-new-feature
   ```
2. Make your changes and ensure all tests pass:
   ```bash
   pnpm test
   ```
3. Run the linter with zero warnings:
   ```bash
   pnpm lint
   ```
4. Open a **Pull Request** against `main` with a clear description of the change.

Please keep PRs focused — one feature or fix per PR makes review faster and merges cleaner.

### Dependency Updates

Automated dependency, GitHub Actions, Docker, and `pnpm` updates are managed by Mend Renovate via [`renovate.json`](renovate.json). See [docs/renovate.md](docs/renovate.md) for the configuration summary, onboarding steps, and Dependency Dashboard workflow.

---

## License

This project is licensed under the **ISC License**.
