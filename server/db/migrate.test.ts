import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Pool, type QueryResult } from 'pg';
import {
  DEFAULT_MIGRATIONS_DIR,
  MIGRATION_LOCK_ID,
  computeChecksum,
  loadMigrationFiles,
  runMigrations,
  type MigrationPoolLike,
} from './migrate.js';
import { createApp } from '../app.js';
import { createMigrationPool } from './pool.js';

function createFakeMigrationPool(options: {
  appliedRows?: Array<{ version: string; checksum: string }>;
  failOnSqlMatch?: string;
}) {
  const executed: Array<{ sql: string; params: unknown[] | undefined }> = [];
  const release = vi.fn();

  const client = {
    query: vi.fn(async (sql: string, params?: unknown[]) => {
      executed.push({ sql, params });
      if (options.failOnSqlMatch && sql.includes(options.failOnSqlMatch)) {
        throw new Error('syntax error in migration');
      }
      if (sql.includes('SELECT version, checksum FROM schema_migrations')) {
        return { rows: options.appliedRows ?? [] } as unknown as QueryResult;
      }
      return { rows: [] } as unknown as QueryResult;
    }),
    release,
  };

  const pool: MigrationPoolLike = {
    connect: vi.fn(async () => client),
  };

  return { pool, client, executed, release };
}

describe('migration runner (unit)', () => {
  it('loads 001_initial_schema.sql with deterministic checksum', async () => {
    const files = await loadMigrationFiles(DEFAULT_MIGRATIONS_DIR);
    expect(files.length).toBeGreaterThanOrEqual(1);
    expect(files[0]?.version).toBe('001_initial_schema.sql');
    expect(files[0]?.sql).toContain('CREATE TABLE IF NOT EXISTS users');
    expect(files[0]?.sql).toContain(
      'CREATE TABLE IF NOT EXISTS user_identities'
    );
    expect(files[0]?.sql).toContain('CREATE TABLE IF NOT EXISTS sessions');
    expect(files[0]?.sql).toContain('CREATE TABLE IF NOT EXISTS spin_history');
    expect(files[0]?.checksum).toBe(computeChecksum(files[0]!.sql));
  });

  it('computes identical checksums for LF and CRLF line endings', () => {
    const lfSql = 'CREATE TABLE a (\n  id INT\n);\n';
    const crlfSql = 'CREATE TABLE a (\r\n  id INT\r\n);\r\n';
    expect(computeChecksum(crlfSql)).toBe(computeChecksum(lfSql));
  });

  it('applies pending migrations in order inside transactions with advisory lock', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vibe-spin-mig-'));
    try {
      await writeFile(join(dir, '002_second.sql'), 'CREATE TABLE b (id INT);');
      await writeFile(join(dir, '001_first.sql'), 'CREATE TABLE a (id INT);');
      await writeFile(join(dir, 'README.md'), 'ignored');

      const { pool, executed, release } = createFakeMigrationPool({});
      const result = await runMigrations(pool, { migrationsDir: dir });

      expect(result).toEqual({
        applied: ['001_first.sql', '002_second.sql'],
        skipped: [],
      });

      const sqls = executed.map((e) => e.sql.trim());
      expect(sqls[0]).toContain('pg_advisory_lock');
      expect(sqls).toContain('CREATE TABLE a (id INT);');
      expect(sqls).toContain('CREATE TABLE b (id INT);');
      expect(sqls.indexOf('CREATE TABLE a (id INT);')).toBeLessThan(
        sqls.indexOf('CREATE TABLE b (id INT);')
      );
      expect(sqls[sqls.length - 1]).toContain('pg_advisory_unlock');
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('skips already-applied migrations when checksums match', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vibe-spin-mig-'));
    try {
      const sql1 = 'CREATE TABLE a (id INT);';
      await writeFile(join(dir, '001_first.sql'), sql1);

      const { pool, executed, release } = createFakeMigrationPool({
        appliedRows: [
          { version: '001_first.sql', checksum: computeChecksum(sql1) },
        ],
      });

      const result = await runMigrations(pool, { migrationsDir: dir });
      expect(result).toEqual({ applied: [], skipped: ['001_first.sql'] });
      expect(executed.some((e) => e.sql === 'BEGIN')).toBe(false);
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('throws on checksum mismatch and still releases lock and client', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vibe-spin-mig-'));
    try {
      await writeFile(join(dir, '001_first.sql'), 'CREATE TABLE a (id INT);');

      const { pool, executed, release } = createFakeMigrationPool({
        appliedRows: [
          { version: '001_first.sql', checksum: 'different-checksum' },
        ],
      });

      await expect(runMigrations(pool, { migrationsDir: dir })).rejects.toThrow(
        /checksum mismatch/i
      );
      expect(executed[executed.length - 1]?.sql).toContain(
        'pg_advisory_unlock'
      );
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('rolls back failed migration and releases lock and client', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vibe-spin-mig-'));
    try {
      await writeFile(join(dir, '001_broken.sql'), 'BROKEN SQL STATEMENT;');

      const { pool, executed, release } = createFakeMigrationPool({
        failOnSqlMatch: 'BROKEN SQL',
      });

      await expect(runMigrations(pool, { migrationsDir: dir })).rejects.toThrow(
        /001_broken\.sql/
      );
      expect(executed.map((e) => e.sql)).toContain('ROLLBACK');
      expect(executed[executed.length - 1]?.sql).toContain(
        'pg_advisory_unlock'
      );
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)(
  'Postgres schema & migrations (integration)',
  () => {
    let pool: Pool;

    beforeAll(async () => {
      pool = new Pool({ connectionString: testDbUrl });
      await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    });

    afterAll(async () => {
      await pool.end();
    });

    it('runs migrations cleanly from an empty database and is idempotent on re-run', async () => {
      const first = await runMigrations(pool);
      expect(first.applied).toEqual(['001_initial_schema.sql']);
      expect(first.skipped).toEqual([]);

      const second = await runMigrations(pool);
      expect(second.applied).toEqual([]);
      expect(second.skipped).toEqual(['001_initial_schema.sql']);
    });

    it('waits past database queryTimeoutMs when another instance holds the migration lock', async () => {
      const migrationPool = createMigrationPool({
        url: testDbUrl!,
        poolMax: 2,
        idleTimeoutMs: 5_000,
        connectionTimeoutMs: 5_000,
        queryTimeoutMs: 100,
        ssl: false,
        sslRejectUnauthorized: true,
      });
      const lockHolder = await pool.connect();

      try {
        await lockHolder.query('SELECT pg_advisory_lock($1)', [
          MIGRATION_LOCK_ID,
        ]);
        const releaseTimer = setTimeout(() => {
          void lockHolder
            .query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID])
            .catch(() => {});
        }, 250);

        try {
          const result = await runMigrations(migrationPool);
          expect(result.applied).toEqual([]);
          expect(result.skipped).toEqual(['001_initial_schema.sql']);
        } finally {
          clearTimeout(releaseTimer);
        }
      } finally {
        try {
          await lockHolder.query('SELECT pg_advisory_unlock($1)', [
            MIGRATION_LOCK_ID,
          ]);
        } catch {
          // Ignore if already unlocked
        }
        lockHolder.release();
        await migrationPool.end();
      }
    });

    it('enforces schema tables, constraints, deduplication, and cascades', async () => {
      const userRes = await pool.query<{ id: string }>(
        `INSERT INTO users (display_name, avatar_url)
       VALUES ($1, $2)
       RETURNING id`,
        ['Alex Spin', 'https://example.com/avatar.png']
      );
      const userId = userRes.rows[0]!.id;

      // All 4 OIDC providers accepted
      for (const provider of ['google', 'github', 'apple', 'meta'] as const) {
        await pool.query(
          `INSERT INTO user_identities (user_id, provider, subject, email)
         VALUES ($1, $2, $3, $4)`,
          [userId, provider, `sub-${provider}-1`, `${provider}@example.com`]
        );
      }

      // Reject unsupported OIDC provider
      await expect(
        pool.query(
          `INSERT INTO user_identities (user_id, provider, subject)
         VALUES ($1, 'unsupported', 'sub-1')`,
          [userId]
        )
      ).rejects.toThrow();

      // Enforce unique (provider, subject)
      await expect(
        pool.query(
          `INSERT INTO user_identities (user_id, provider, subject)
         VALUES ($1, 'google', 'sub-google-1')`,
          [userId]
        )
      ).rejects.toThrow();

      // Sessions table works
      await pool.query(
        `INSERT INTO sessions (id, user_id, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '7 days')`,
        ['session-token-hash-1', userId]
      );

      // Spin history supports SpinEntry fields & idempotent deduplication by (user_id, id)
      const ts = Date.now();
      await pool.query(
        `INSERT INTO spin_history (id, user_id, wheel_name, label, color, ts)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id, id) DO NOTHING`,
        ['spin-1', userId, 'Team Lunch', 'Tacos', '#ff2d95', ts]
      );
      await pool.query(
        `INSERT INTO spin_history (id, user_id, wheel_name, label, color, ts)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id, id) DO NOTHING`,
        ['spin-1', userId, 'Team Lunch', 'Tacos', '#ff2d95', ts]
      );

      const historyRes = await pool.query<{ id: string; ts: string }>(
        'SELECT id, ts FROM spin_history WHERE user_id = $1 ORDER BY ts DESC',
        [userId]
      );
      expect(historyRes.rows).toHaveLength(1);
      expect(historyRes.rows[0]).toEqual({ id: 'spin-1', ts: String(ts) });

      // Deleting user cascades to identities, sessions, and spin_history
      await pool.query('DELETE FROM users WHERE id = $1', [userId]);

      const [identities, sessions, history] = await Promise.all([
        pool.query(
          'SELECT COUNT(*)::int AS count FROM user_identities WHERE user_id = $1',
          [userId]
        ),
        pool.query(
          'SELECT COUNT(*)::int AS count FROM sessions WHERE user_id = $1',
          [userId]
        ),
        pool.query(
          'SELECT COUNT(*)::int AS count FROM spin_history WHERE user_id = $1',
          [userId]
        ),
      ]);

      expect(identities.rows[0]?.count).toBe(0);
      expect(sessions.rows[0]?.count).toBe(0);
      expect(history.rows[0]?.count).toBe(0);
    });

    it('serves GET /api/health as 200 ok against live Postgres', async () => {
      const app = createApp({
        db: pool,
        config: { corsOrigin: null, nodeEnv: 'test' },
      });

      const res = await app.request('/api/health');
      expect(res.status).toBe(200);
      const body = (await res.json()) as { status: string; database: string };
      expect(body.status).toBe('ok');
      expect(body.database).toBe('connected');
    });
  }
);
