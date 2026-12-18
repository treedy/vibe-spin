import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { ServerConfig } from './config.js';
import type { Queryable } from './db/pool.js';
import { createHealthRouter } from './routes/health.js';

export interface AppDependencies {
  db: Queryable;
  config: Pick<ServerConfig, 'corsOrigin' | 'nodeEnv'> & {
    staticDir?: string | null;
  };
  healthCheckTimeoutMs?: number | undefined;
}

function isApiPath(path: string): boolean {
  return path === '/api' || path.startsWith('/api/');
}

export function createApp({
  db,
  config,
  healthCheckTimeoutMs,
}: AppDependencies): Hono {
  const app = new Hono();

  if (config.corsOrigin) {
    const allowedOrigins = config.corsOrigin
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);

    app.use(
      '/api/*',
      cors({
        origin: (origin) => (allowedOrigins.includes(origin) ? origin : ''),
        credentials: true,
        allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        allowHeaders: ['Content-Type', 'Authorization'],
      })
    );
  }

  app.route(
    '/api/health',
    createHealthRouter(db, { timeoutMs: healthCheckTimeoutMs })
  );

  if (config.staticDir) {
    const staticMiddleware = serveStatic({ root: config.staticDir });
    const spaFallback = serveStatic({
      root: config.staticDir,
      path: 'index.html',
    });

    app.use('*', async (c, next) => {
      if (isApiPath(c.req.path)) {
        return next();
      }
      return staticMiddleware(c, next);
    });

    app.get('*', async (c, next) => {
      if (isApiPath(c.req.path)) {
        return next();
      }
      return spaFallback(c, next);
    });
  }

  app.notFound((c) => c.json({ error: 'Not Found' }, 404));

  app.onError((err, c) => {
    if (config.nodeEnv !== 'test') {
      console.error('[server] Unhandled error:', err);
    }
    return c.json({ error: 'Internal Server Error' }, 500);
  });

  return app;
}
