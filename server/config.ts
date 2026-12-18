export type NodeEnv = 'development' | 'production' | 'test';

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
}

type EnvMap = Record<string, string | undefined>;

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
  const host = env.HOST?.trim() || '0.0.0.0';
  const corsOrigin = env.CORS_ORIGIN?.trim() || null;
  const staticDir = env.STATIC_DIR?.trim() || null;

  return {
    nodeEnv: parseNodeEnv(env.NODE_ENV),
    host,
    port: parseInteger(env.PORT, 'PORT', 3001, { min: 1, max: 65_535 }),
    corsOrigin,
    staticDir,
    autoMigrate: parseBoolean(env.AUTO_MIGRATE, 'AUTO_MIGRATE', false),
    database: loadDatabaseConfig(env),
  };
}
