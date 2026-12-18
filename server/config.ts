export type NodeEnv = 'development' | 'production' | 'test';

export const OIDC_PROVIDERS = ['google', 'github', 'apple', 'meta'] as const;
export type OidcProviderId = (typeof OIDC_PROVIDERS)[number];

export type CookieSameSite = 'Lax' | 'Strict' | 'None';

export interface StandardOidcProviderConfig {
  clientId: string;
  clientSecret: string;
}

export type AppleOidcProviderConfig =
  | {
      clientId: string;
      teamId: string;
      keyId: string;
      privateKey: string;
    }
  | {
      clientId: string;
      clientSecret: string;
    };

export interface OidcProvidersConfig {
  google: StandardOidcProviderConfig | null;
  github: StandardOidcProviderConfig | null;
  apple: AppleOidcProviderConfig | null;
  meta: StandardOidcProviderConfig | null;
}

export interface AuthConfig {
  publicUrl: string;
  postLoginRedirectUrl: string;
  sessionCookieName: string;
  sessionTtlSeconds: number;
  cookieSecure: boolean;
  cookieSameSite: CookieSameSite;
  stateSecret: string | null;
  providers: OidcProvidersConfig;
}

export interface DatabaseConfig {
  url: string;
  poolMax: number;
  idleTimeoutMs: number;
  connectionTimeoutMs: number;
  queryTimeoutMs: number;
  ssl: boolean;
  sslRejectUnauthorized: boolean;
}

export interface ServerConfig {
  nodeEnv: NodeEnv;
  host: string;
  port: number;
  corsOrigin: string | null;
  staticDir: string | null;
  autoMigrate: boolean;
  database: DatabaseConfig;
  auth: AuthConfig;
}

type EnvMap = Record<string, string | undefined>;

const DEFAULT_SESSION_COOKIE_NAME = 'vibespin_session';
const DEFAULT_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const COOKIE_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function trimOrNull(raw: string | undefined): string | null {
  if (raw === undefined) {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed === '' ? null : trimmed;
}

function parseHttpUrl(raw: string, name: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid ${name}: expected http(s) URL, got "${raw}"`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Invalid ${name}: expected http(s) URL, got "${raw}"`);
  }

  return parsed.toString().replace(/\/+$/, '');
}

function hasAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function parsePostLoginRedirectUrl(raw: string | undefined): string {
  if (raw !== undefined && hasAsciiControlChar(raw)) {
    throw new Error(
      `Invalid AUTH_SUCCESS_REDIRECT_URL: contains unsafe control characters`
    );
  }

  const value = trimOrNull(raw);
  if (value === null) {
    return '/';
  }

  if (value.startsWith('/')) {
    if (value.startsWith('//') || value.includes('\\')) {
      throw new Error(
        `Invalid AUTH_SUCCESS_REDIRECT_URL: unsafe relative path "${raw}"`
      );
    }
    return value;
  }

  return parseHttpUrl(value, 'AUTH_SUCCESS_REDIRECT_URL');
}

function parseCookieName(raw: string | undefined): string {
  const value = trimOrNull(raw);
  if (value === null) {
    return DEFAULT_SESSION_COOKIE_NAME;
  }
  if (!COOKIE_NAME_RE.test(value)) {
    throw new Error(
      `Invalid SESSION_COOKIE_NAME: contains invalid cookie name characters`
    );
  }
  return value;
}

function parseSameSite(raw: string | undefined): CookieSameSite {
  const value = trimOrNull(raw);
  if (value === null) {
    return 'Lax';
  }
  const normalized = value.toLowerCase();
  if (normalized === 'lax') return 'Lax';
  if (normalized === 'strict') return 'Strict';
  if (normalized === 'none') return 'None';

  throw new Error(
    `Invalid COOKIE_SAME_SITE: expected "Lax", "Strict", or "None", got "${raw}"`
  );
}

function parseStandardProvider(
  env: EnvMap,
  prefix: string
): StandardOidcProviderConfig | null {
  const clientIdKey = `${prefix}_CLIENT_ID`;
  const clientSecretKey = `${prefix}_CLIENT_SECRET`;
  const clientId = trimOrNull(env[clientIdKey]);
  const clientSecret = trimOrNull(env[clientSecretKey]);

  if (clientId === null && clientSecret === null) {
    return null;
  }
  if (clientId === null) {
    throw new Error(
      `Incomplete OIDC config: ${clientSecretKey} is set without ${clientIdKey}`
    );
  }
  if (clientSecret === null) {
    throw new Error(
      `Incomplete OIDC config: ${clientIdKey} is set without ${clientSecretKey}`
    );
  }

  return { clientId, clientSecret };
}

function parseAppleProvider(env: EnvMap): AppleOidcProviderConfig | null {
  const clientId = trimOrNull(env.OIDC_APPLE_CLIENT_ID);
  const clientSecret = trimOrNull(env.OIDC_APPLE_CLIENT_SECRET);
  const teamId = trimOrNull(env.OIDC_APPLE_TEAM_ID);
  const keyId = trimOrNull(env.OIDC_APPLE_KEY_ID);
  const rawPrivateKey = trimOrNull(env.OIDC_APPLE_PRIVATE_KEY);
  const privateKey =
    rawPrivateKey !== null ? rawPrivateKey.replace(/\\n/g, '\n') : null;

  const anySet =
    clientId !== null ||
    clientSecret !== null ||
    teamId !== null ||
    keyId !== null ||
    privateKey !== null;

  if (!anySet) {
    return null;
  }

  if (clientId === null) {
    throw new Error(
      'Incomplete Apple OIDC config: OIDC_APPLE_CLIENT_ID is required when Apple auth variables are set'
    );
  }

  const anySigningKeySet =
    teamId !== null || keyId !== null || privateKey !== null;

  if (anySigningKeySet) {
    if (teamId === null || keyId === null || privateKey === null) {
      throw new Error(
        'Incomplete Apple OIDC config: OIDC_APPLE_TEAM_ID, OIDC_APPLE_KEY_ID, and OIDC_APPLE_PRIVATE_KEY must all be set together'
      );
    }
    return { clientId, teamId, keyId, privateKey };
  }

  if (clientSecret !== null) {
    return { clientId, clientSecret };
  }

  throw new Error(
    'Incomplete Apple OIDC config: set either (OIDC_APPLE_TEAM_ID, OIDC_APPLE_KEY_ID, OIDC_APPLE_PRIVATE_KEY) or OIDC_APPLE_CLIENT_SECRET'
  );
}

export function createDefaultAuthConfig(
  options: { nodeEnv?: NodeEnv; port?: number } = {}
): AuthConfig {
  const nodeEnv = options.nodeEnv ?? 'development';
  const port = options.port ?? 3001;
  return {
    publicUrl: `http://localhost:${port}`,
    postLoginRedirectUrl: '/',
    sessionCookieName: DEFAULT_SESSION_COOKIE_NAME,
    sessionTtlSeconds: DEFAULT_SESSION_TTL_SECONDS,
    cookieSecure: nodeEnv === 'production',
    cookieSameSite: 'Lax',
    stateSecret: null,
    providers: {
      google: null,
      github: null,
      apple: null,
      meta: null,
    },
  };
}

export function loadAuthConfig(
  env: EnvMap = process.env,
  options: { nodeEnv?: NodeEnv; port?: number } = {}
): AuthConfig {
  const nodeEnv = options.nodeEnv ?? parseNodeEnv(env.NODE_ENV);
  const port =
    options.port ??
    parseInteger(env.PORT, 'PORT', 3001, { min: 1, max: 65_535 });

  const rawPublicUrl = trimOrNull(env.APP_PUBLIC_URL);
  const publicUrl =
    rawPublicUrl !== null
      ? parseHttpUrl(rawPublicUrl, 'APP_PUBLIC_URL')
      : `http://localhost:${port}`;

  const postLoginRedirectUrl = parsePostLoginRedirectUrl(
    env.AUTH_SUCCESS_REDIRECT_URL
  );
  const sessionCookieName = parseCookieName(env.SESSION_COOKIE_NAME);
  const sessionTtlSeconds = parseInteger(
    env.SESSION_TTL_SECONDS,
    'SESSION_TTL_SECONDS',
    DEFAULT_SESSION_TTL_SECONDS,
    { min: 60 }
  );
  const cookieSecure = parseBoolean(
    env.COOKIE_SECURE,
    'COOKIE_SECURE',
    nodeEnv === 'production'
  );
  const cookieSameSite = parseSameSite(env.COOKIE_SAME_SITE);

  if (cookieSameSite === 'None' && !cookieSecure) {
    throw new Error(
      'Invalid COOKIE_SAME_SITE: "None" requires COOKIE_SECURE=true'
    );
  }

  const stateSecret = trimOrNull(env.AUTH_STATE_SECRET);
  if (stateSecret !== null && stateSecret.length < 32) {
    throw new Error(
      'Invalid AUTH_STATE_SECRET: must be at least 32 characters long'
    );
  }

  return {
    publicUrl,
    postLoginRedirectUrl,
    sessionCookieName,
    sessionTtlSeconds,
    cookieSecure,
    cookieSameSite,
    stateSecret,
    providers: {
      google: parseStandardProvider(env, 'OIDC_GOOGLE'),
      github: parseStandardProvider(env, 'OIDC_GITHUB'),
      apple: parseAppleProvider(env),
      meta: parseStandardProvider(env, 'OIDC_META'),
    },
  };
}

function parseInteger(
  raw: string | undefined,
  name: string,
  defaultValue: number,
  options: { min: number; max?: number }
): number {
  if (raw === undefined || raw.trim() === '') {
    return defaultValue;
  }

  if (!/^-?\d+$/.test(raw.trim())) {
    throw new Error(`Invalid ${name}: expected integer, got "${raw}"`);
  }

  const parsed = Number.parseInt(raw.trim(), 10);
  if (
    parsed < options.min ||
    (options.max !== undefined && parsed > options.max)
  ) {
    const range =
      options.max !== undefined
        ? `${options.min}..${options.max}`
        : `>= ${options.min}`;
    throw new Error(
      `Invalid ${name}: expected integer in range ${range}, got ${parsed}`
    );
  }

  return parsed;
}

function parseBoolean(
  raw: string | undefined,
  name: string,
  defaultValue: boolean
): boolean {
  if (raw === undefined || raw.trim() === '') {
    return defaultValue;
  }

  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') {
    return true;
  }
  if (normalized === 'false' || normalized === '0') {
    return false;
  }

  throw new Error(
    `Invalid ${name}: expected boolean ("true"/"false"), got "${raw}"`
  );
}

function parseNodeEnv(raw: string | undefined): NodeEnv {
  if (raw === undefined || raw.trim() === '') {
    return 'development';
  }
  const value = raw.trim();
  if (value === 'development' || value === 'production' || value === 'test') {
    return value;
  }
  throw new Error(
    `Invalid NODE_ENV: expected "development", "production", or "test", got "${raw}"`
  );
}

export function loadDatabaseConfig(env: EnvMap = process.env): DatabaseConfig {
  const url = env.DATABASE_URL?.trim();
  if (!url) {
    throw new Error(
      'Missing required environment variable DATABASE_URL (e.g. postgres://user:pass@localhost:5432/vibespin)'
    );
  }

  return {
    url,
    poolMax: parseInteger(env.DATABASE_POOL_MAX, 'DATABASE_POOL_MAX', 10, {
      min: 1,
    }),
    idleTimeoutMs: parseInteger(
      env.DATABASE_POOL_IDLE_TIMEOUT_MS,
      'DATABASE_POOL_IDLE_TIMEOUT_MS',
      30_000,
      { min: 0 }
    ),
    connectionTimeoutMs: parseInteger(
      env.DATABASE_CONNECTION_TIMEOUT_MS,
      'DATABASE_CONNECTION_TIMEOUT_MS',
      5_000,
      { min: 1 }
    ),
    queryTimeoutMs: parseInteger(
      env.DATABASE_QUERY_TIMEOUT_MS,
      'DATABASE_QUERY_TIMEOUT_MS',
      5_000,
      { min: 1 }
    ),
    ssl: parseBoolean(env.DATABASE_SSL, 'DATABASE_SSL', false),
    sslRejectUnauthorized: parseBoolean(
      env.DATABASE_SSL_REJECT_UNAUTHORIZED,
      'DATABASE_SSL_REJECT_UNAUTHORIZED',
      true
    ),
  };
}

export function loadConfig(env: EnvMap = process.env): ServerConfig {
  const nodeEnv = parseNodeEnv(env.NODE_ENV);
  const host = env.HOST?.trim() || '0.0.0.0';
  const port = parseInteger(env.PORT, 'PORT', 3001, { min: 1, max: 65_535 });
  const corsOrigin = env.CORS_ORIGIN?.trim() || null;
  const staticDir = env.STATIC_DIR?.trim() || null;

  return {
    nodeEnv,
    host,
    port,
    corsOrigin,
    staticDir,
    autoMigrate: parseBoolean(env.AUTO_MIGRATE, 'AUTO_MIGRATE', false),
    database: loadDatabaseConfig(env),
    auth: loadAuthConfig(env, { nodeEnv, port }),
  };
}
