# Authentication & OIDC Configuration

Vibe Spin supports optional user sign-in via OpenID Connect (OIDC) and OAuth 2.0 using **Google**, **GitHub**, **Apple**, and **Meta**.

Authentication is completely optional:

- If no providers are configured or the backend is unreachable (for example, in a static-only deployment), Vibe Spin continues to work locally with zero friction.
- Only providers configured on the server appear in the sign-in modal.

---

## How It Works

### Frontend UI (`.avatar-btn`)

The account button in the top navigation bar reflects the current session state:

- **Signed out:** Clicking the avatar button opens the **Sign in** modal listing enabled OIDC providers. If the backend is unreachable or no providers are configured, a status message explains that sign-in is unavailable while local features remain usable.
- **Signed in:** Displays the user's profile avatar (only `http:`/`https:` URLs are rendered; missing or failed images fall back to initials or a user icon). Clicking opens the **Account** popover showing display name, email, linked providers, and a **Sign out** button.
- **Callback errors:** If an OIDC provider returns an error or callback verification fails, the backend redirects back with `?auth_error=<code>`. The frontend displays a friendly dismissible error banner/toast and removes `auth_error` from the URL without disturbing other query parameters (such as `?wheel=...`) or the URL hash.

### Backend Auth Endpoints

All endpoints return `Cache-Control: no-store`.

| Method         | Path                           | Description                                                                                                                                                                                                             |
| -------------- | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`          | `/api/auth/me`                 | Returns `{ authenticated, user, providers }` for the current session cookie.                                                                                                                                            |
| `GET`          | `/api/auth/providers`          | Returns `{ providers }` listing enabled provider IDs.                                                                                                                                                                   |
| `GET`          | `/api/auth/login/:provider`    | Starts the login flow for `google`, `github`, `apple`, or `meta`. Accepts an optional relative `returnTo` query parameter and redirects (`302`) to the provider.                                                        |
| `GET` / `POST` | `/api/auth/callback/:provider` | Handles the OAuth/OIDC callback (`POST` `form_post` for Apple, `GET` for Google/GitHub/Meta), verifies state/nonce/PKCE, sets the encrypted session cookie, and redirects to `returnTo` or `AUTH_SUCCESS_REDIRECT_URL`. |
| `POST`         | `/api/auth/logout`             | Validates request `Origin` against `APP_PUBLIC_URL`, request origin, and `CORS_ORIGIN`, deletes the session, clears the session cookie, and returns `{ ok: true }`.                                                     |

---

## Server Setup

### 1. Prerequisites

- **Node.js** ≥ 20
- **pnpm** ≥ 9
- **PostgreSQL** (required by the backend server for storing users, linked identities, and sessions)

### 2. Create `.env`

Copy `.env.example` to `.env` in the repository root and fill in your environment values:

```bash
cp .env.example .env
```

#### Core Server & Database Variables

| Variable       | Required | Default       | Description                                                                                                |
| -------------- | -------- | ------------- | ---------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL` | Yes      | —             | PostgreSQL connection string (e.g. `postgres://vibespin:vibespin@localhost:5432/vibespin`).                |
| `NODE_ENV`     | No       | `development` | `development`, `production`, or `test`.                                                                    |
| `HOST`         | No       | `0.0.0.0`     | HTTP server bind host.                                                                                     |
| `PORT`         | No       | `3001`        | HTTP server port.                                                                                          |
| `AUTO_MIGRATE` | No       | `false`       | Set `true` to run pending SQL migrations automatically on server startup.                                  |
| `CORS_ORIGIN`  | No       | —             | Comma-separated list of allowed frontend origins for `/api/*` (e.g. `http://localhost:5173` in local dev). |
| `STATIC_DIR`   | No       | —             | Path to built frontend static assets (e.g. `build`) when serving the SPA and API from the same server.     |

#### Auth & Session Variables

| Variable                    | Required                  | Default                                 | Description                                                                                                                                                                                                                           |
| --------------------------- | ------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `APP_PUBLIC_URL`            | No                        | `http://localhost:<PORT>`               | Public origin/base URL used to build OAuth callback URLs (`<APP_PUBLIC_URL>/api/auth/callback/<provider>`). Must be `https://` in production and is **required** to be `https://` for Sign in with Apple.                             |
| `AUTH_SUCCESS_REDIRECT_URL` | No                        | `/`                                     | Fallback redirect target after login if no `returnTo` query parameter was supplied. Accepts a safe relative path (e.g. `/`) or an `http(s)` URL.                                                                                      |
| `SESSION_COOKIE_NAME`       | No                        | `vibespin_session`                      | Name of the HTTP-only session cookie. The short-lived OAuth transaction cookie uses `<SESSION_COOKIE_NAME>_oauth`.                                                                                                                    |
| `SESSION_TTL_SECONDS`       | No                        | `2592000` (30 days)                     | Session lifetime in seconds (minimum `60`). Expired sessions are cleaned up hourly.                                                                                                                                                   |
| `COOKIE_SECURE`             | No                        | `true` in production, `false` otherwise | Marks cookies as `Secure`. Required when `COOKIE_SAME_SITE=None`.                                                                                                                                                                     |
| `COOKIE_SAME_SITE`          | No                        | `Lax`                                   | `Lax`, `Strict`, or `None` (`None` requires `COOKIE_SECURE=true`).                                                                                                                                                                    |
| `AUTH_STATE_SECRET`         | Recommended in production | Random per-process secret               | Secret string (**at least 32 characters**) used to encrypt/authenticate short-lived OAuth transaction cookies. Set a stable value in production or multi-instance deployments so in-flight logins survive restarts or load balancing. |

Generate a strong `AUTH_STATE_SECRET`:

```bash
openssl rand -hex 32
```

### 3. Run Database Migrations

Apply PostgreSQL schema migrations before starting the server (or set `AUTO_MIGRATE=true`):

```bash
pnpm db:migrate
```

For production builds:

```bash
pnpm db:migrate:prod
```

### 4. Start the Server

#### Local Development (Frontend + Backend)

Run the backend API server and Vite dev server in separate terminals:

```bash
# Terminal 1: API server (default http://localhost:3001)
pnpm dev:server

# Terminal 2: Vite frontend (http://localhost:5173, proxies /api -> http://localhost:3001)
pnpm dev
```

Vite proxies `/api` requests to `http://localhost:3001` by default (configurable via `API_PROXY_TARGET`). When using the Vite dev proxy, set `APP_PUBLIC_URL=http://localhost:5173` (or point `AUTH_SUCCESS_REDIRECT_URL=http://localhost:5173` if your provider callback goes directly to `:3001`).

#### Production

Build both client and server bundles and serve them together:

```bash
pnpm build
STATIC_DIR=build pnpm start:server
```

---

## Configuring OIDC Providers

Each provider is enabled automatically when its required environment variables are set, and disabled when all of its variables are unset. Partial configuration (for example, setting a client ID without a secret) causes the server to fail fast at startup with a descriptive error.

All callback URLs follow the pattern:

```text
<APP_PUBLIC_URL>/api/auth/callback/<provider>
```

---

### Google

- **Callback URL:** `<APP_PUBLIC_URL>/api/auth/callback/google`
- **Scopes requested:** `openid email profile`
- **Security:** OIDC discovery + JWKS ID token verification + nonce + PKCE (`S256`)

#### Setup Steps

1. Open the [Google Cloud Console — APIs & Services → Credentials](https://console.cloud.google.com/apis/credentials).
2. Configure the **OAuth consent screen** if you have not already done so.
3. Click **Create Credentials → OAuth client ID** and choose **Web application**.
4. Under **Authorized redirect URIs**, add `<APP_PUBLIC_URL>/api/auth/callback/google`.
5. Copy the **Client ID** and **Client Secret** into `.env`:

```env
OIDC_GOOGLE_CLIENT_ID=your-google-client-id.apps.googleusercontent.com
OIDC_GOOGLE_CLIENT_SECRET=your-google-client-secret
```

#### Official Documentation

- [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect)
- [Google Identity OAuth 2.0 for Web Server Applications](https://developers.google.com/identity/protocols/oauth2/web-server)

---

### GitHub

- **Callback URL:** `<APP_PUBLIC_URL>/api/auth/callback/github`
- **Scopes requested:** `read:user user:email`
- **Security:** State cookie + PKCE (`S256`)

#### Setup Steps

1. Open [GitHub Developer Settings → OAuth Apps](https://github.com/settings/developers) and click **New OAuth App**.
2. Set **Homepage URL** to `<APP_PUBLIC_URL>`.
3. Set **Authorization callback URL** to `<APP_PUBLIC_URL>/api/auth/callback/github`.
4. Generate a new **Client Secret** and add both values to `.env`:

```env
OIDC_GITHUB_CLIENT_ID=your-github-client-id
OIDC_GITHUB_CLIENT_SECRET=your-github-client-secret
```

#### Official Documentation

- [Creating an OAuth app (GitHub Docs)](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app)
- [Authorizing OAuth apps (GitHub Docs)](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)

---

### Apple (Sign in with Apple)

- **Callback URL:** `<APP_PUBLIC_URL>/api/auth/callback/apple`
- **Scopes requested:** `openid name email`
- **Callback mode:** Cross-site `POST` (`response_mode=form_post`)
- **Security:** OIDC discovery + JWKS ID token verification + nonce (Apple does not use PKCE on `/auth/token`)

> **HTTPS requirement:** Apple requires an **HTTPS** redirect URI and sends callbacks via cross-site `POST` (`form_post`). Because browsers only attach cookies on cross-site POSTs with `SameSite=None; Secure`, `APP_PUBLIC_URL` must use `https://` for Apple sign-in to complete. (For local testing, expose your server over HTTPS via a tunnel such as Cloudflare Tunnel or ngrok.)

#### Setup Steps

1. Sign in to the [Apple Developer Portal — Certificates, Identifiers & Profiles](https://developer.apple.com/account/resources/identifiers/list).
2. Create an **App ID** with **Sign in with Apple** enabled (if you do not already have one).
3. Create a **Services ID** (this identifier is your `OIDC_APPLE_CLIENT_ID`), enable **Sign in with Apple**, and click **Configure**:
   - Add your domain (without `https://`) under **Domains and Subdomains**.
   - Add `<APP_PUBLIC_URL>/api/auth/callback/apple` under **Return URLs**.
4. Under **Keys**, create a new key with **Sign in with Apple** enabled, download the `.p8` private key file, and note the **Key ID** and your 10-character **Team ID** (visible in Apple Developer Membership details).
5. Add the signing credentials to `.env` (recommended — Vibe Spin automatically signs short-lived 5-minute `ES256` client secret JWTs on demand; escaped `\n` newlines are supported):

```env
OIDC_APPLE_CLIENT_ID=com.example.vibespin.web
OIDC_APPLE_TEAM_ID=ABCDE12345
OIDC_APPLE_KEY_ID=12345ABCDE
OIDC_APPLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----"
```

Alternatively, if you generate and rotate Apple client secret JWTs externally, you can supply a static secret instead of the Team ID / Key ID / Private Key tuple:

```env
OIDC_APPLE_CLIENT_ID=com.example.vibespin.web
OIDC_APPLE_CLIENT_SECRET=your-pre-signed-apple-jwt
```

#### Official Documentation

- [Sign in with Apple Overview](https://developer.apple.com/sign-in-with-apple/)
- [Configuring your webpage for Sign in with Apple](https://developer.apple.com/documentation/sign_in_with_apple/configuring_your_webpage_for_sign_in_with_apple)
- [Creating a client secret for Sign in with Apple](https://developer.apple.com/documentation/accountorganizationaldatasharing/creating-a-client-secret)

---

### Meta (Facebook Login)

- **Callback URL:** `<APP_PUBLIC_URL>/api/auth/callback/meta`
- **Scopes requested:** `openid email public_profile`
- **Security:** OIDC discovery + JWKS ID token verification + nonce + PKCE (`S256`)

#### Setup Steps

1. Open the [Meta for Developers App Dashboard](https://developers.facebook.com/apps/) and create or select an app.
2. Add the **Facebook Login** (or **Facebook Login for Business**) product.
3. Under **Facebook Login → Settings**, add `<APP_PUBLIC_URL>/api/auth/callback/meta` to **Valid OAuth Redirect URIs**.
4. From **App Settings → Basic**, copy the **App ID** and **App Secret** into `.env`:

```env
OIDC_META_CLIENT_ID=your-meta-app-id
OIDC_META_CLIENT_SECRET=your-meta-app-secret
```

#### Official Documentation

- [Meta Facebook Login — OpenID Connect Code Flow](https://developers.facebook.com/docs/facebook-login/advanced/oidc-code-flow)
- [Meta Facebook Login for the Web](https://developers.facebook.com/docs/facebook-login/web)

---

## Troubleshooting

| Symptom / Error                                             | Likely Cause & Fix                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign-in modal shows _"Sign-in is currently unavailable"_    | The backend API (`/api/auth/me`) is not running or not reachable from the frontend. Verify `pnpm dev:server` is running and `API_PROXY_TARGET` / reverse proxy routes `/api/*` to the backend.                                                                        |
| Sign-in modal shows _"No sign-in providers are configured"_ | Backend is running, but no `OIDC_*` variables are set in `.env`. Configure at least one provider and restart the server.                                                                                                                                              |
| Redirect URI mismatch on provider login screen              | Ensure the registered redirect URI in the provider console matches `<APP_PUBLIC_URL>/api/auth/callback/<provider>` verbatim (including scheme, host, port, and no trailing slash).                                                                                    |
| `?auth_error=invalid_auth_state` or `missing_auth_state`    | The short-lived OAuth transaction cookie was missing, expired (10-minute TTL), or encrypted with a different secret. Set a persistent `AUTH_STATE_SECRET` (≥ 32 chars), check `APP_PUBLIC_URL` matches the browser origin, and ensure Apple callbacks use `https://`. |
| `POST /api/auth/logout` returns `403 Forbidden origin`      | The browser's `Origin` header does not match `APP_PUBLIC_URL`, the request URL origin, or `CORS_ORIGIN`. Add the frontend origin to `CORS_ORIGIN` or align `APP_PUBLIC_URL`.                                                                                          |
