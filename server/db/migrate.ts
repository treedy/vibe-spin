import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Queryable } from './pool.js';

export const DEFAULT_MIGRATIONS_DIR = fileURLToPath(
  new URL('./migrations', import.meta.url)
);

export const MIGRATION_LOCK_ID = 782461938;

export interface MigrationFile {
  version: string;
  sql: string;
  checksum: string;
}

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

export interface RunMigrationsOptions {
  migrationsDir?: string;
}

export interface MigrationClientLike extends Queryable {
  release(): void;
}

export interface MigrationPoolLike {
  connect(): Promise<MigrationClientLike>;
}

export function computeChecksum(sql: string): string {
  const normalized = sql.replace(/\r\n/g, '\n');
  return createHash('sha256').update(normalized, 'utf8').digest('hex');
}

export async function loadMigrationFiles(
  migrationsDir: string = DEFAULT_MIGRATIONS_DIR
): Promise<MigrationFile[]> {
  const entries = await readdir(migrationsDir, { withFileTypes: true });
  const sqlFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const migrations: MigrationFile[] = [];
  for (const filename of sqlFiles) {
    const sql = await readFile(join(migrationsDir, filename), 'utf8');
    migrations.push({
      version: filename,
      sql,
      checksum: computeChecksum(sql),
    });
  }

  return migrations;
}

export async function runMigrations(
  pool: MigrationPoolLike,
  options: RunMigrationsOptions = {}
): Promise<MigrationResult> {
  const migrationsDir = options.migrationsDir ?? DEFAULT_MIGRATIONS_DIR;
  const migrations = await loadMigrationFiles(migrationsDir);
  const client = await pool.connect();

  let lockAcquired = false;
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    lockAcquired = true;

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        checksum TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const existing = await client.query<{ version: string; checksum: string }>(
      'SELECT version, checksum FROM schema_migrations ORDER BY version ASC'
    );

    const appliedByVersion = new Map<string, string>(
      existing.rows.map((row) => [row.version, row.checksum])
    );

    const applied: string[] = [];
    const skipped: string[] = [];

    for (const migration of migrations) {
      const existingChecksum = appliedByVersion.get(migration.version);
      if (existingChecksum !== undefined) {
        if (existingChecksum !== migration.checksum) {
          throw new Error(
            `Migration checksum mismatch for "${migration.version}": database has ${existingChecksum}, disk has ${migration.checksum}`
          );
        }
        skipped.push(migration.version);
        continue;
      }

      await client.query('BEGIN');
      try {
        await client.query(migration.sql);
        await client.query(
          'INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)',
          [migration.version, migration.checksum]
        );
        await client.query('COMMIT');
        applied.push(migration.version);
      } catch (err) {
        await client.query('ROLLBACK');
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(`Migration "${migration.version}" failed: ${message}`, {
          cause: err,
        });
      }
    }

    return { applied, skipped };
  } finally {
    if (lockAcquired) {
      try {
        await client.query('SELECT pg_advisory_unlock($1)', [
          MIGRATION_LOCK_ID,
        ]);
      } catch {
        // Ignore unlock errors when connection is already broken
      }
    }
    client.release();
  }
}
