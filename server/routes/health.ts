import { Hono } from 'hono';
import { checkDatabaseConnection, type Queryable } from '../db/pool.js';

export interface HealthResponse {
  status: 'ok' | 'degraded';
  service: 'vibe-spin-api';
  database: 'connected' | 'disconnected';
  timestamp: string;
}

export interface HealthRouterOptions {
  timeoutMs?: number | undefined;
}

export function createHealthRouter(
  db: Queryable,
  options: HealthRouterOptions = {}
): Hono {
  const health = new Hono();

  health.get('/', async (c) => {
    const dbReady = await checkDatabaseConnection(db, options.timeoutMs);
    const body: HealthResponse = {
      status: dbReady ? 'ok' : 'degraded',
      service: 'vibe-spin-api',
      database: dbReady ? 'connected' : 'disconnected',
      timestamp: new Date().toISOString(),
    };

    return c.json(body, dbReady ? 200 : 503);
  });

  return health;
}
