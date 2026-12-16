import 'dotenv/config';
import { serve } from '@hono/node-server';
import { loadConfig } from './config.js';
import { createApp } from './app.js';
import { checkDatabaseConnection, createPool } from './db/pool.js';
import { runMigrations } from './db/migrate.js';

async function start(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.database);

  if (config.autoMigrate) {
    const result = await runMigrations(pool);
    console.log(
      `[server] Auto-migrations complete (applied: ${result.applied.length}, skipped: ${result.skipped.length})`
    );
  }

  const dbConnected = await checkDatabaseConnection(pool);
  if (dbConnected) {
    console.log('[server] Connected to Postgres');
  } else {
    console.warn(
      '[server] Postgres is not reachable yet; /api/health will report 503 until connected'
    );
  }

  const app = createApp({ db: pool, config });

  const server = serve(
    {
      fetch: app.fetch,
      hostname: config.host,
      port: config.port,
    },
    (info) => {
      console.log(
        `[server] VibeSpin API listening on http://${info.address}:${info.port}`
      );
    }
  );

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] Received ${signal}, shutting down...`);
    server.close(async () => {
      try {
        await pool.end();
        console.log('[server] Shutdown complete');
        process.exit(0);
      } catch (err) {
        console.error('[server] Error closing Postgres pool:', err);
        process.exit(1);
      }
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

start().catch((err) => {
  console.error('[server] Fatal startup error:', err);
  process.exit(1);
});
