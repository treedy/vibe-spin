import { describe, expect, it, vi } from 'vitest';
import type { QueryResult } from 'pg';
import {
  buildPoolConfig,
  checkDatabaseConnection,
  createMigrationPool,
  type Queryable,
} from './pool.js';

describe('db pool helpers', () => {
  it('builds PoolConfig without ssl when ssl is disabled', () => {
    const poolConfig = buildPoolConfig({
      url: 'postgres://user:pass@localhost:5432/vibespin',
      poolMax: 12,
      idleTimeoutMs: 20_000,
      connectionTimeoutMs: 4_000,
      queryTimeoutMs: 6_000,
      ssl: false,
      sslRejectUnauthorized: true,
    });

    expect(poolConfig).toEqual({
      connectionString: 'postgres://user:pass@localhost:5432/vibespin',
      max: 12,
      idleTimeoutMillis: 20_000,
      connectionTimeoutMillis: 4_000,
      query_timeout: 6_000,
    });
  });

  it('builds PoolConfig with ssl options when ssl is enabled', () => {
    const poolConfig = buildPoolConfig({
      url: 'postgres://user:pass@localhost:5432/vibespin',
      poolMax: 10,
      idleTimeoutMs: 30_000,
      connectionTimeoutMs: 5_000,
      queryTimeoutMs: 5_000,
      ssl: true,
      sslRejectUnauthorized: false,
    });

    expect(poolConfig.ssl).toEqual({ rejectUnauthorized: false });
  });

  it('omits query_timeout when queryTimeout is disabled', () => {
    const poolConfig = buildPoolConfig(
      {
        url: 'postgres://user:pass@localhost:5432/vibespin',
        poolMax: 10,
        idleTimeoutMs: 30_000,
        connectionTimeoutMs: 5_000,
        queryTimeoutMs: 5_000,
        ssl: false,
        sslRejectUnauthorized: true,
      },
      { queryTimeout: false }
    );

    expect(poolConfig.query_timeout).toBeUndefined();
    expect('query_timeout' in poolConfig).toBe(false);
  });

  it('creates migration pool without query_timeout', async () => {
    const migrationPool = createMigrationPool({
      url: 'postgres://user:pass@localhost:5432/vibespin',
      poolMax: 10,
      idleTimeoutMs: 30_000,
      connectionTimeoutMs: 5_000,
      queryTimeoutMs: 5_000,
      ssl: false,
      sslRejectUnauthorized: true,
    });

    try {
      expect(migrationPool.options.query_timeout).toBeUndefined();
      expect('query_timeout' in migrationPool.options).toBe(false);
    } finally {
      await migrationPool.end();
    }
  });

  it('checks database connection safely', async () => {
    const okDb: Queryable = {
      query: vi.fn(async () => ({ rows: [] }) as unknown as QueryResult),
    };
    const badDb: Queryable = {
      query: vi.fn(async () => {
        throw new Error('ECONNREFUSED');
      }),
    };

    expect(await checkDatabaseConnection(okDb)).toBe(true);
    expect(await checkDatabaseConnection(badDb)).toBe(false);
  });

  it('returns false promptly when database query hangs past timeout', async () => {
    const hangingDb: Queryable = {
      query: vi.fn(() => new Promise<QueryResult>(() => {})),
    };

    const result = await checkDatabaseConnection(hangingDb, 25);
    expect(result).toBe(false);
  });
});
