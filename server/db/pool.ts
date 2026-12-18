import {
  Pool,
  type PoolConfig,
  type QueryResult,
  type QueryResultRow,
} from 'pg';
import type { DatabaseConfig } from '../config.js';

export interface Queryable {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[]
  ): Promise<QueryResult<R>>;
}

export const DEFAULT_HEALTH_CHECK_TIMEOUT_MS = 3_000;

export interface CreatePoolOptions {
  /**
   * Apply `config.queryTimeoutMs` to queries executed through this pool.
   * Defaults to `true`. Set to `false` for migration pools so advisory locks
   * and long-running DDL statements are not aborted by the app query timeout.
   */
  queryTimeout?: boolean | undefined;
}

export function buildPoolConfig(
  config: DatabaseConfig,
  options: CreatePoolOptions = {}
): PoolConfig {
  const poolConfig: PoolConfig = {
    connectionString: config.url,
    max: config.poolMax,
    idleTimeoutMillis: config.idleTimeoutMs,
    connectionTimeoutMillis: config.connectionTimeoutMs,
  };

  if (options.queryTimeout !== false) {
    poolConfig.query_timeout = config.queryTimeoutMs;
  }

  if (config.ssl) {
    poolConfig.ssl = {
      rejectUnauthorized: config.sslRejectUnauthorized,
    };
  }

  return poolConfig;
}

export function createPool(
  config: DatabaseConfig,
  options: CreatePoolOptions = {}
): Pool {
  const pool = new Pool(buildPoolConfig(config, options));

  pool.on('error', (err) => {
    console.error(
      '[db] Unexpected error on idle Postgres client:',
      err.message
    );
  });

  return pool;
}

export function createMigrationPool(config: DatabaseConfig): Pool {
  return createPool(config, { queryTimeout: false });
}

export async function checkDatabaseConnection(
  db: Queryable,
  timeoutMs: number = DEFAULT_HEALTH_CHECK_TIMEOUT_MS
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const queryPromise = db
    .query('SELECT 1')
    .then(() => true)
    .catch(() => false);

  const timeoutPromise = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
    timer.unref?.();
  });

  try {
    return await Promise.race([queryPromise, timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}
