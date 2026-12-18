import 'dotenv/config';
import { serve } from '@hono/node-server';
import { loadConfig } from './config.js';
import { createApp } from './app.js';
import {
  checkDatabaseConnection,
  createMigrationPool,
  createPool,
} from './db/pool.js';
import { runMigrations } from './db/migrate.js';

async function start(): Promise<void> {
  const config = loadConfig();

  if (config.autoMigrate) {
    const migrationPool = createMigrationPool(config.database);
    try {
      const result = await runMigrations(migrationPool);
      console.log(
        `[server] Auto-migrations complete (applied: ${result.applied.length}, skipped: ${result.skipped.length})`
      );
    } finally {
      await migrationPool.end();
    }
  }

  const pool = createPool(config.database);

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

  const SHUTDOWN_TIMEOUT_MS = 10_000;
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] Received ${signal}, shutting down...`);

    const forceExitTimer = setTimeout(async () => {
      console.warn(
        '[server] Graceful shutdown timed out; forcing remaining connections closed'
      );
      if ('closeAllConnections' in server) {
        server.closeAllConnections();
      }
      try {
        await pool.end();
      } catch (err) {
        console.error('[server] Error closing Postgres pool:', err);
      }
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceExitTimer.unref();

    server.close(async () => {
      clearTimeout(forceExitTimer);
      try {
        await pool.end();
        console.log('[server] Shutdown complete');
        process.exit(0);
      } catch (err) {
        console.error('[server] Error closing Postgres pool:', err);
        process.exit(1);
      }
    });

    if ('closeIdleConnections' in server) {
      server.closeIdleConnections();
    }
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

start().catch((err) => {
  console.error('[server] Fatal startup error:', err);
  process.exit(1);
});
