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

export function buildPoolConfig(config: DatabaseConfig): PoolConfig {
  const poolConfig: PoolConfig = {
    connectionString: config.url,
    max: config.poolMax,
    idleTimeoutMillis: config.idleTimeoutMs,
    connectionTimeoutMillis: config.connectionTimeoutMs,
    query_timeout: config.queryTimeoutMs,
  };

  if (config.ssl) {
    poolConfig.ssl = {
      rejectUnauthorized: config.sslRejectUnauthorized,
    };
  }

  return poolConfig;
}

export function createPool(config: DatabaseConfig): Pool {
  const pool = new Pool(buildPoolConfig(config));

  pool.on('error', (err) => {
    console.error(
      '[db] Unexpected error on idle Postgres client:',
      err.message
    );
  });

  return pool;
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
