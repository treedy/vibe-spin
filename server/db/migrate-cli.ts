import 'dotenv/config';
import { loadDatabaseConfig } from '../config.js';
import { createMigrationPool } from './pool.js';
import { runMigrations } from './migrate.js';

async function main(): Promise<void> {
  const dbConfig = loadDatabaseConfig();
  const pool = createMigrationPool(dbConfig);

  try {
    const result = await runMigrations(pool);
    console.log(
      `[db:migrate] Complete. Applied: ${result.applied.length}, Skipped: ${result.skipped.length}`
    );
    if (result.applied.length > 0) {
      console.log(
        `[db:migrate] Applied migrations: ${result.applied.join(', ')}`
      );
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('[db:migrate] Failed:', err);
  process.exit(1);
});
