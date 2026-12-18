import type { Context, MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import type { NodeEnv } from '../config.js';
import { clearSessionCookie } from './cookies.js';
import type { AuthenticatedUser } from './repository.js';
import type { AuthService } from './service.js';

export interface AuthVariables {
  user: AuthenticatedUser | null;
  sessionToken: string | null;
  authResolved: boolean;
  authError: unknown;
}

export interface AppEnv {
  Variables: AuthVariables;
}

export interface AuthMiddlewareOptions {
  nodeEnv?: NodeEnv | undefined;
}

async function resolveSession(
  c: Context<AppEnv>,
  authService: AuthService
): Promise<AuthenticatedUser | null> {
  if (c.get('authResolved')) {
    const authError = c.get('authError');
    if (authError !== null) {
      throw authError;
    }
    return c.get('user');
  }

  const rawToken = getCookie(c, authService.config.sessionCookieName);
  if (!rawToken) {
    c.set('user', null);
    c.set('sessionToken', null);
    c.set('authError', null);
    c.set('authResolved', true);
    return null;
  }

  let user: AuthenticatedUser | null;
  try {
    user = await authService.getUserBySessionToken(rawToken);
  } catch (err) {
    const lookupError = err ?? new Error('Session lookup failed');
    c.set('user', null);
    c.set('sessionToken', null);
    c.set('authError', lookupError);
    c.set('authResolved', true);
    throw lookupError;
  }

  if (!user) {
    clearSessionCookie(c, authService.config);
    c.set('user', null);
    c.set('sessionToken', null);
    c.set('authError', null);
    c.set('authResolved', true);
    return null;
  }

  c.set('user', user);
  c.set('sessionToken', rawToken);
  c.set('authError', null);
  c.set('authResolved', true);
  return user;
}

export function createOptionalAuthMiddleware(
  authService: AuthService,
  options: AuthMiddlewareOptions = {}
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const alreadyResolved = Boolean(c.get('authResolved'));
    try {
      await resolveSession(c, authService);
    } catch (err) {
      if (!alreadyResolved && options.nodeEnv !== 'test') {
        console.error('[auth] Optional session lookup failed:', err);
      }
    }
    return next();
  };
}

export function createRequireAuthMiddleware(
  authService: AuthService,
  options: AuthMiddlewareOptions = {}
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const alreadyResolved = Boolean(c.get('authResolved'));
    let user: AuthenticatedUser | null;
    try {
      user = await resolveSession(c, authService);
    } catch (err) {
      if (!alreadyResolved && options.nodeEnv !== 'test') {
        console.error('[auth] Required session lookup failed:', err);
      }
      c.header('Cache-Control', 'no-store');
      return c.json({ error: 'Authentication service unavailable' }, 503);
    }
    if (!user) {
      c.header('Cache-Control', 'no-store');
      return c.json({ error: 'Unauthorized' }, 401);
    }
    return next();
  };
}

export function getAuthenticatedUser(
  c: Context<AppEnv>
): AuthenticatedUser | null {
  return c.get('user') ?? null;
}
