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

export function buildPoolConfig(config: DatabaseConfig): PoolConfig {
  const poolConfig: PoolConfig = {
    connectionString: config.url,
    max: config.poolMax,
    idleTimeoutMillis: config.idleTimeoutMs,
    connectionTimeoutMillis: config.connectionTimeoutMs,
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

export async function checkDatabaseConnection(db: Queryable): Promise<boolean> {
  try {
    await db.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}
