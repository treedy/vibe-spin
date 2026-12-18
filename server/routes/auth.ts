import { Hono, type Context } from 'hono';
import { getCookie } from 'hono/cookie';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { NodeEnv, OidcProviderId } from '../config.js';
import {
  AuthStateError,
  OidcProviderError,
  appendQueryParam,
  clearSessionCookie,
  clearTransactionCookie,
  createOptionalAuthMiddleware,
  isOidcProviderId,
  setSessionCookie,
  setTransactionCookie,
  type AppEnv,
  type AuthService,
  type AuthenticatedUser,
} from '../auth/index.js';

export interface AuthMeResponse {
  authenticated: boolean;
  user: AuthenticatedUser | null;
  providers: OidcProviderId[];
}

export interface AuthProvidersResponse {
  providers: OidcProviderId[];
}

export interface AuthRouterOptions {
  allowedOrigins?: string[] | undefined;
  nodeEnv?: NodeEnv | undefined;
}

function sanitizeErrorCode(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '_');
  return cleaned.slice(0, 64) || 'auth_failed';
}

function asFormString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function isAllowedLogoutOrigin(
  originHeader: string | undefined,
  requestUrl: string,
  publicUrl: string,
  allowedOrigins: string[]
): boolean {
  if (!originHeader) {
    return true;
  }

  for (const candidate of [publicUrl, requestUrl]) {
    try {
      if (originHeader === new URL(candidate).origin) {
        return true;
      }
    } catch {
      // Ignore malformed candidate URL
    }
  }

  return allowedOrigins.includes(originHeader);
}

export function createAuthRouter(
  authService: AuthService,
  options: AuthRouterOptions = {}
): Hono<AppEnv> {
  const auth = new Hono<AppEnv>();
  const nodeEnv = options.nodeEnv;
  const optionalAuth = createOptionalAuthMiddleware(authService, { nodeEnv });
  const allowedOrigins = options.allowedOrigins ?? [];

  auth.get('/providers', (c) => {
    c.header('Cache-Control', 'no-store');
    const body: AuthProvidersResponse = {
      providers: authService.getEnabledProviders(),
    };
    return c.json(body, 200);
  });

  auth.get('/me', optionalAuth, (c) => {
    c.header('Cache-Control', 'no-store');
    const user = c.get('user');
    const body: AuthMeResponse = {
      authenticated: user !== null,
      user,
      providers: authService.getEnabledProviders(),
    };
    return c.json(body, 200);
  });

  auth.get('/login/:provider', async (c) => {
    c.header('Cache-Control', 'no-store');
    const rawProvider = c.req.param('provider') ?? '';

    if (!isOidcProviderId(rawProvider)) {
      return c.json(
        {
          error: `Unknown authentication provider "${rawProvider}"`,
          code: 'UNKNOWN_PROVIDER',
        },
        404
      );
    }

    if (!authService.isProviderEnabled(rawProvider)) {
      return c.json(
        {
          error: `Authentication provider "${rawProvider}" is not configured`,
          code: 'PROVIDER_NOT_CONFIGURED',
        },
        404
      );
    }

    try {
      const returnTo = c.req.query('returnTo');
      const {
        authorizationUrl,
        transactionCookieValue,
        transactionCookieAttributes,
      } = await authService.startLogin(rawProvider, returnTo);

      setTransactionCookie(
        c,
        authService,
        transactionCookieValue,
        transactionCookieAttributes
      );

      return c.redirect(authorizationUrl, 302);
    } catch (err) {
      if (err instanceof OidcProviderError) {
        return c.json(
          { error: err.message, code: err.code },
          err.statusCode as ContentfulStatusCode
        );
      }
      throw err;
    }
  });

  const handleCallback = async (c: Context<AppEnv>, method: 'GET' | 'POST') => {
    c.header('Cache-Control', 'no-store');
    const rawProvider = c.req.param('provider') ?? '';

    if (!isOidcProviderId(rawProvider)) {
      return c.json(
        {
          error: `Unknown authentication provider "${rawProvider}"`,
          code: 'UNKNOWN_PROVIDER',
        },
        404
      );
    }

    if (!authService.isProviderEnabled(rawProvider)) {
      return c.json(
        {
          error: `Authentication provider "${rawProvider}" is not configured`,
          code: 'PROVIDER_NOT_CONFIGURED',
        },
        404
      );
    }

    const txCookieAttributes =
      authService.getTransactionCookieAttributes(rawProvider);

    const txCookieValue = getCookie(c, authService.transactionCookieName);
    clearTransactionCookie(c, authService, txCookieAttributes);

    const redirectWithAuthError = (errorCode: string) => {
      const tx = authService.readTransaction(txCookieValue);
      const fallbackTarget =
        tx?.redirectTo ?? authService.config.postLoginRedirectUrl;
      const errorRedirect = appendQueryParam(
        fallbackTarget,
        'auth_error',
        sanitizeErrorCode(errorCode)
      );
      return c.redirect(errorRedirect, 302);
    };

    let code: string | undefined;
    let state: string | undefined;
    let providerError: string | undefined;
    let appleUserRaw: string | undefined;

    if (method === 'POST') {
      const formBody = await c.req.parseBody();
      code = asFormString(formBody.code);
      state = asFormString(formBody.state);
      providerError = asFormString(formBody.error);
      appleUserRaw = asFormString(formBody.user);
    } else {
      code = c.req.query('code');
      state = c.req.query('state');
      providerError = c.req.query('error');
    }

    if (providerError) {
      return redirectWithAuthError(providerError);
    }

    try {
      const existingSessionToken = getCookie(
        c,
        authService.config.sessionCookieName
      );
      const result = await authService.completeCallback({
        provider: rawProvider,
        transactionCookieValue: txCookieValue,
        state,
        code,
        appleUserRaw,
        existingSessionToken,
      });

      setSessionCookie(c, authService.config, result.session.token);
      return c.redirect(result.redirectTo, 302);
    } catch (err) {
      if (err instanceof AuthStateError || err instanceof OidcProviderError) {
        if (nodeEnv !== 'test') {
          console.error(
            `[auth] Callback failed for provider "${rawProvider}" (${err.code}):`,
            err
          );
        }
        return redirectWithAuthError(err.code);
      }
      throw err;
    }
  };

  auth.get('/callback/:provider', (c) => handleCallback(c, 'GET'));
  auth.post('/callback/:provider', (c) => handleCallback(c, 'POST'));

  auth.post('/logout', async (c) => {
    c.header('Cache-Control', 'no-store');
    const originHeader = c.req.header('origin');
    if (
      !isAllowedLogoutOrigin(
        originHeader,
        c.req.url,
        authService.config.publicUrl,
        allowedOrigins
      )
    ) {
      return c.json({ error: 'Forbidden origin' }, 403);
    }

    const rawToken = getCookie(c, authService.config.sessionCookieName);
    await authService.logout(rawToken);
    clearSessionCookie(c, authService.config);

    return c.json({ ok: true }, 200);
  });

  return auth;
}
