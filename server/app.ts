import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import {
  AuthService,
  createOptionalAuthMiddleware,
  type AppEnv,
} from './auth/index.js';
import {
  createDefaultAuthConfig,
  type AuthConfig,
  type ServerConfig,
} from './config.js';
import type { Queryable } from './db/pool.js';
import {
  PostgresHistoryRepository,
  type HistoryRepository,
} from './history/index.js';
import { createAuthRouter } from './routes/auth.js';
import { createHealthRouter } from './routes/health.js';
import { createHistoryRouter } from './routes/history.js';

export interface AppDependencies {
  db: Queryable;
  config: Pick<ServerConfig, 'corsOrigin' | 'nodeEnv'> & {
    staticDir?: string | null;
    auth?: AuthConfig;
  };
  healthCheckTimeoutMs?: number | undefined;
  authService?: AuthService | undefined;
  historyRepository?: HistoryRepository | undefined;
}

function isApiPath(path: string): boolean {
  return path === '/api' || path.startsWith('/api/');
}

export function createApp({
  db,
  config,
  healthCheckTimeoutMs,
  authService: providedAuthService,
  historyRepository: providedHistoryRepository,
}: AppDependencies): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  const allowedOrigins = config.corsOrigin
    ? config.corsOrigin
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean)
    : [];

  if (allowedOrigins.length > 0) {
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

  const authConfig =
    config.auth ?? createDefaultAuthConfig({ nodeEnv: config.nodeEnv });
  const authService = providedAuthService ?? new AuthService(db, authConfig);
  const optionalAuth = createOptionalAuthMiddleware(authService, {
    nodeEnv: config.nodeEnv,
  });

  app.route(
    '/api/health',
    createHealthRouter(db, { timeoutMs: healthCheckTimeoutMs })
  );

  app.use('/api/*', async (c, next) => {
    if (c.req.path === '/api/health' || c.req.path.startsWith('/api/health/')) {
      return next();
    }
    return optionalAuth(c, next);
  });

  app.route(
    '/api/auth',
    createAuthRouter(authService, { allowedOrigins, nodeEnv: config.nodeEnv })
  );

  const historyRepository =
    providedHistoryRepository ?? new PostgresHistoryRepository(db);

  app.route(
    '/api/history',
    createHistoryRouter({
      authService,
      repository: historyRepository,
      allowedOrigins,
      nodeEnv: config.nodeEnv,
    })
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
