import { Hono } from 'hono';
import type { QueryResult } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import {
  AuthService,
  createRequireAuthMiddleware,
  generateRandomToken,
  getAuthenticatedUser,
  hashSessionToken,
  type AppEnv,
  type AuthRepository,
  type AuthenticatedUser,
  type CreatedSession,
  type FetchLike,
  type VerifiedOidcIdentity,
} from '../auth/index.js';
import {
  createDefaultAuthConfig,
  type AuthConfig,
  type NodeEnv,
  type OidcProviderId,
} from '../config.js';
import type { Queryable } from '../db/pool.js';

function createMockDb(): Queryable {
  return {
    query: vi.fn(async () => ({ rows: [{ '?column?': 1 }] }) as QueryResult),
  };
}

class InMemoryAuthRepository implements AuthRepository {
  private userSeq = 0;
  private users = new Map<string, AuthenticatedUser>();
  private identities = new Map<string, string>();
  private sessions = new Map<string, { userId: string; expiresAt: Date }>();
  private readonly now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  async upsertUserFromIdentity(
    identity: VerifiedOidcIdentity
  ): Promise<AuthenticatedUser> {
    const key = `${identity.provider}:${identity.subject}`;
    const existingUserId = this.identities.get(key);
    if (existingUserId) {
      const existing = this.users.get(existingUserId)!;
      const updated: AuthenticatedUser = {
        ...existing,
        displayName: identity.displayName ?? existing.displayName,
        avatarUrl: identity.avatarUrl ?? existing.avatarUrl,
        email: identity.email ?? existing.email,
      };
      this.users.set(existingUserId, updated);
      return updated;
    }

    const userId = `user-${++this.userSeq}`;
    const created: AuthenticatedUser = {
      id: userId,
      displayName: identity.displayName,
      avatarUrl: identity.avatarUrl,
      email: identity.email,
      providers: [identity.provider],
    };
    this.users.set(userId, created);
    this.identities.set(key, userId);
    return created;
  }

  async createSession(
    userId: string,
    ttlSeconds: number
  ): Promise<CreatedSession> {
    const token = generateRandomToken(32);
    const sessionId = hashSessionToken(token);
    const expiresAt = new Date(this.now() + ttlSeconds * 1000);
    this.sessions.set(sessionId, { userId, expiresAt });
    return { token, sessionId, expiresAt };
  }

  async findUserBySessionToken(
    rawToken: string
  ): Promise<AuthenticatedUser | null> {
    const sessionId = hashSessionToken(rawToken);
    const session = this.sessions.get(sessionId);
    if (!session || session.expiresAt.getTime() <= this.now()) {
      return null;
    }
    return this.users.get(session.userId) ?? null;
  }

  async deleteSessionByToken(rawToken: string): Promise<void> {
    this.sessions.delete(hashSessionToken(rawToken));
  }

  async deleteExpiredSessions(): Promise<number> {
    let removed = 0;
    for (const [id, session] of this.sessions.entries()) {
      if (session.expiresAt.getTime() <= this.now()) {
        this.sessions.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  activeSessionCount(): number {
    return this.sessions.size;
  }
}

function getSetCookies(res: Response): string[] {
  const headersWithGetSetCookie = res.headers as Headers & {
    getSetCookie?: () => string[];
  };
  if (typeof headersWithGetSetCookie.getSetCookie === 'function') {
    return headersWithGetSetCookie.getSetCookie();
  }
  const single = res.headers.get('set-cookie');
  return single ? [single] : [];
}

function extractCookiePair(
  res: Response,
  cookieName: string
): { pair: string; rawHeader: string } {
  const header = getSetCookies(res).find((h) => h.startsWith(`${cookieName}=`));
  if (!header) {
    throw new Error(`Expected Set-Cookie for ${cookieName}`);
  }
  const pair = header.split(';')[0]!;
  return { pair, rawHeader: header };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createOidcMocks() {
  let lastNonce = '';
  const fetchFn: FetchLike = async (input) => {
    const url = String(input);
    if (
      url === 'https://accounts.google.com/.well-known/openid-configuration'
    ) {
      return jsonResponse({
        issuer: 'https://accounts.google.com',
        authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
        token_endpoint: 'https://oauth2.googleapis.com/token',
        jwks_uri: 'https://www.googleapis.com/oauth2/v3/certs',
      });
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      return jsonResponse({ id_token: 'google.jwt' });
    }
    if (url === 'https://github.com/login/oauth/access_token') {
      return jsonResponse({ access_token: 'gh-token' });
    }
    if (url === 'https://api.github.com/user') {
      return jsonResponse({
        id: 101,
        login: 'ghuser',
        name: 'GitHub User',
        email: 'gh@example.com',
        avatar_url: 'https://avatars.githubusercontent.com/u/101',
      });
    }
    if (url === 'https://appleid.apple.com/.well-known/openid-configuration') {
      return jsonResponse({
        issuer: 'https://appleid.apple.com',
        authorization_endpoint: 'https://appleid.apple.com/auth/authorize',
        token_endpoint: 'https://appleid.apple.com/auth/token',
        jwks_uri: 'https://appleid.apple.com/auth/keys',
      });
    }
    if (url === 'https://appleid.apple.com/auth/token') {
      return jsonResponse({ id_token: 'apple.jwt' });
    }
    if (url === 'https://graph.facebook.com/v21.0/oauth/access_token') {
      return jsonResponse({ id_token: 'meta.jwt', access_token: 'meta-tok' });
    }
    if (url === 'https://www.facebook.com/.well-known/openid-configuration') {
      return jsonResponse({
        issuer: 'https://www.facebook.com',
        jwks_uri: 'https://www.facebook.com/.well-known/oauth/openid/jwks/',
      });
    }
    throw new Error(`Unexpected outbound fetch: ${url}`);
  };

  const verifyIdToken = async ({ idToken }: { idToken: string }) => {
    if (idToken === 'google.jwt') {
      return {
        sub: 'google-1',
        email: 'google@example.com',
        name: 'Google User',
        picture: 'https://example.com/google.png',
        nonce: lastNonce,
      };
    }
    if (idToken === 'apple.jwt') {
      return {
        sub: 'apple-1',
        email: 'apple@privaterelay.appleid.com',
        nonce: lastNonce,
      };
    }
    if (idToken === 'meta.jwt') {
      return {
        sub: 'meta-1',
        email: 'meta@example.com',
        name: 'Meta User',
        picture: 'https://example.com/meta.png',
        nonce: lastNonce,
      };
    }
    throw new Error('Unknown id_token');
  };

  return {
    fetchFn,
    verifyIdToken,
    setNonce: (nonce: string) => {
      lastNonce = nonce;
    },
  };
}

function buildTestHarness(
  options: {
    providers?: Partial<AuthConfig['providers']>;
    cookieSecure?: boolean;
    publicUrl?: string;
    nodeEnv?: NodeEnv;
    now?: () => number;
    fetchFn?: FetchLike;
  } = {}
) {
  const db = createMockDb();
  const now = options.now ?? (() => Date.now());
  const nodeEnv = options.nodeEnv ?? 'test';
  const repository = new InMemoryAuthRepository(now);
  const mocks = createOidcMocks();

  const authConfig: AuthConfig = {
    ...createDefaultAuthConfig({ nodeEnv, port: 3001 }),
    publicUrl: options.publicUrl ?? 'https://spin.example.com',
    cookieSecure: options.cookieSecure ?? false,
    stateSecret: 'test-auth-state-secret-at-least-32-chars!',
    providers: {
      google: options.providers?.google ?? null,
      github: options.providers?.github ?? null,
      apple: options.providers?.apple ?? null,
      meta: options.providers?.meta ?? null,
    },
  };

  const authService = new AuthService(db, authConfig, {
    repository,
    now,
    providerRegistryOptions: {
      fetchFn: options.fetchFn ?? mocks.fetchFn,
      verifyIdToken: mocks.verifyIdToken,
    },
  });

  const app = createApp({
    db,
    config: {
      corsOrigin: 'https://app.example.com',
      nodeEnv,
      auth: authConfig,
    },
    authService,
  });

  app.get(
    '/api/protected/profile',
    createRequireAuthMiddleware(authService, { nodeEnv }),
    (c) => c.json({ user: getAuthenticatedUser(c) })
  );

  app.get('/api/public/optional', (c) =>
    c.json({ user: getAuthenticatedUser(c) })
  );

  return { app, authService, repository, mocks };
}

describe('OIDC authentication routes and middleware', () => {
  it('starts cleanly with zero configured providers and disables unconfigured routes', async () => {
    const { app } = buildTestHarness();

    const health = await app.request('/api/health');
    expect(health.status).toBe(200);

    const providers = await app.request('/api/auth/providers');
    expect(providers.status).toBe(200);
    expect(await providers.json()).toEqual({ providers: [] });

    const me = await app.request('/api/auth/me');
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({
      authenticated: false,
      user: null,
      providers: [],
    });

    const disabledLogin = await app.request('/api/auth/login/google');
    expect(disabledLogin.status).toBe(404);
    expect(await disabledLogin.json()).toMatchObject({
      code: 'PROVIDER_NOT_CONFIGURED',
    });

    const unknownLogin = await app.request('/api/auth/login/unknown');
    expect(unknownLogin.status).toBe(404);
    expect(await unknownLogin.json()).toMatchObject({
      code: 'UNKNOWN_PROVIDER',
    });

    const disabledCallback = await app.request(
      '/api/auth/callback/meta?code=123&state=abc'
    );
    expect(disabledCallback.status).toBe(404);
  });

  const providerCases: Array<{
    provider: OidcProviderId;
    expectedDisplayName: string;
    expectedEmail: string;
    expectedAvatarUrl: string | null;
    callbackMethod: 'GET' | 'POST';
    cookieSecure: boolean;
  }> = [
    {
      provider: 'google',
      expectedDisplayName: 'Google User',
      expectedEmail: 'google@example.com',
      expectedAvatarUrl: 'https://example.com/google.png',
      callbackMethod: 'GET',
      cookieSecure: true,
    },
    {
      provider: 'github',
      expectedDisplayName: 'GitHub User',
      expectedEmail: 'gh@example.com',
      expectedAvatarUrl: 'https://avatars.githubusercontent.com/u/101',
      callbackMethod: 'GET',
      cookieSecure: false,
    },
    {
      provider: 'apple',
      expectedDisplayName: 'Apple Person',
      expectedEmail: 'apple@privaterelay.appleid.com',
      expectedAvatarUrl: null,
      callbackMethod: 'POST',
      cookieSecure: true,
    },
    {
      provider: 'meta',
      expectedDisplayName: 'Meta User',
      expectedEmail: 'meta@example.com',
      expectedAvatarUrl: 'https://example.com/meta.png',
      callbackMethod: 'GET',
      cookieSecure: true,
    },
  ];

  for (const testCase of providerCases) {
    it(`completes full OIDC flow for ${testCase.provider} and issues secure session cookie`, async () => {
      const { app, repository, mocks } = buildTestHarness({
        cookieSecure: testCase.cookieSecure,
        providers: {
          google: { clientId: 'g-id', clientSecret: 'g-sec' },
          github: { clientId: 'gh-id', clientSecret: 'gh-sec' },
          apple: { clientId: 'com.example.app', clientSecret: 'apple-sec' },
          meta: { clientId: 'm-id', clientSecret: 'm-sec' },
        },
      });

      const startRes = await app.request(
        `/api/auth/login/${testCase.provider}?returnTo=/wheels`
      );
      expect(startRes.status).toBe(302);
      expect(startRes.headers.get('cache-control')).toBe('no-store');

      const location = new URL(startRes.headers.get('location')!);
      const state = location.searchParams.get('state')!;
      const nonce = location.searchParams.get('nonce') ?? '';
      expect(state).toBeTruthy();
      mocks.setNonce(nonce);

      const txCookie = extractCookiePair(startRes, 'vibespin_session_oauth');
      expect(txCookie.rawHeader).toContain('HttpOnly');
      expect(txCookie.rawHeader).toContain('Path=/api/auth/callback');
      if (testCase.provider === 'apple' && testCase.cookieSecure) {
        expect(txCookie.rawHeader).toContain('SameSite=None');
        expect(txCookie.rawHeader).toContain('Secure');
      } else {
        expect(txCookie.rawHeader).toContain('SameSite=Lax');
      }

      let callbackRes: Response;
      if (testCase.callbackMethod === 'POST') {
        const body = new URLSearchParams({
          code: 'auth-code-123',
          state,
          user: JSON.stringify({
            name: { firstName: 'Apple', lastName: 'Person' },
          }),
        });
        callbackRes = await app.request(
          `/api/auth/callback/${testCase.provider}`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              Cookie: txCookie.pair,
            },
            body: body.toString(),
          }
        );
      } else {
        callbackRes = await app.request(
          `/api/auth/callback/${testCase.provider}?code=auth-code-123&state=${encodeURIComponent(state)}`,
          {
            headers: { Cookie: txCookie.pair },
          }
        );
      }

      expect(callbackRes.status).toBe(302);
      expect(callbackRes.headers.get('location')).toBe('/wheels');

      const sessionCookie = extractCookiePair(callbackRes, 'vibespin_session');
      expect(sessionCookie.rawHeader).toContain('HttpOnly');
      expect(sessionCookie.rawHeader).toContain('SameSite=Lax');
      expect(sessionCookie.rawHeader).toContain('Path=/');
      if (testCase.cookieSecure) {
        expect(sessionCookie.rawHeader).toContain('Secure');
      } else {
        expect(sessionCookie.rawHeader).not.toContain('Secure');
      }

      const clearedTxHeader = getSetCookies(callbackRes).find((h) =>
        h.startsWith('vibespin_session_oauth=')
      );
      expect(clearedTxHeader).toContain('Max-Age=0');

      const meRes = await app.request('/api/auth/me', {
        headers: { Cookie: sessionCookie.pair },
      });
      expect(meRes.status).toBe(200);
      expect(await meRes.json()).toEqual({
        authenticated: true,
        user: {
          id: 'user-1',
          displayName: testCase.expectedDisplayName,
          avatarUrl: testCase.expectedAvatarUrl,
          email: testCase.expectedEmail,
          providers: [testCase.provider],
        },
        providers: ['google', 'github', 'apple', 'meta'],
      });
      expect(repository.activeSessionCount()).toBe(1);
    });
  }

  it('rejects CSRF attacks with 302 auth_error redirects: missing cookie, tampered cookie, state mismatch, cross-provider replay', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { app } = buildTestHarness({
        providers: {
          google: { clientId: 'g-id', clientSecret: 'g-sec' },
          github: { clientId: 'gh-id', clientSecret: 'gh-sec' },
        },
      });

      // Missing transaction cookie falls back to postLoginRedirectUrl
      const noCookie = await app.request(
        '/api/auth/callback/google?code=123&state=abc'
      );
      expect(noCookie.status).toBe(302);
      expect(noCookie.headers.get('location')).toBe(
        '/?auth_error=invalid_auth_state'
      );

      // Start Google flow with returnTo
      const startRes = await app.request(
        '/api/auth/login/google?returnTo=/wheels'
      );
      const state = new URL(startRes.headers.get('location')!).searchParams.get(
        'state'
      )!;
      const txCookie = extractCookiePair(startRes, 'vibespin_session_oauth');

      // Mismatched state redirects back to transaction's redirectTo
      const badState = await app.request(
        '/api/auth/callback/google?code=123&state=forged-state',
        { headers: { Cookie: txCookie.pair } }
      );
      expect(badState.status).toBe(302);
      expect(badState.headers.get('location')).toBe(
        '/wheels?auth_error=invalid_auth_state'
      );

      // Cross-provider replay (Google cookie submitted to GitHub callback)
      const crossProvider = await app.request(
        `/api/auth/callback/github?code=123&state=${encodeURIComponent(state)}`,
        { headers: { Cookie: txCookie.pair } }
      );
      expect(crossProvider.status).toBe(302);
      expect(crossProvider.headers.get('location')).toBe(
        '/wheels?auth_error=invalid_auth_state'
      );

      // Tampered transaction cookie falls back to postLoginRedirectUrl
      const tampered = await app.request(
        `/api/auth/callback/google?code=123&state=${encodeURIComponent(state)}`,
        { headers: { Cookie: `${txCookie.pair}tampered` } }
      );
      expect(tampered.status).toBe(302);
      expect(tampered.headers.get('location')).toBe(
        '/?auth_error=invalid_auth_state'
      );

      // Logging is skipped when nodeEnv=test
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('redirects with auth_error and logs server-side when OIDC exchange fails in non-test env', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const failingFetch: FetchLike = async (input) => {
        const url = String(input);
        if (
          url === 'https://accounts.google.com/.well-known/openid-configuration'
        ) {
          return jsonResponse({
            issuer: 'https://accounts.google.com',
            authorization_endpoint:
              'https://accounts.google.com/o/oauth2/v2/auth',
            token_endpoint: 'https://oauth2.googleapis.com/token',
            jwks_uri: 'https://www.googleapis.com/oauth2/v3/certs',
          });
        }
        if (url === 'https://oauth2.googleapis.com/token') {
          return jsonResponse({ error: 'invalid_grant' }, 400);
        }
        throw new Error(`Unexpected fetch: ${url}`);
      };

      const { app } = buildTestHarness({
        nodeEnv: 'production',
        fetchFn: failingFetch,
        providers: {
          google: { clientId: 'g-id', clientSecret: 'g-sec' },
        },
      });

      const startRes = await app.request(
        '/api/auth/login/google?returnTo=/wheels'
      );
      const state = new URL(startRes.headers.get('location')!).searchParams.get(
        'state'
      )!;
      const txCookie = extractCookiePair(startRes, 'vibespin_session_oauth');

      const callbackRes = await app.request(
        `/api/auth/callback/google?code=bad-code&state=${encodeURIComponent(state)}`,
        { headers: { Cookie: txCookie.pair } }
      );
      expect(callbackRes.status).toBe(302);
      expect(callbackRes.headers.get('location')).toBe(
        '/wheels?auth_error=token_exchange_failed'
      );
      expect(errorSpy).toHaveBeenCalledTimes(1);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('sanitizes encoded control chars in returnTo query parameter end-to-end', async () => {
    const { app, mocks } = buildTestHarness({
      providers: {
        google: { clientId: 'g-id', clientSecret: 'g-sec' },
      },
    });

    const startRes = await app.request(
      '/api/auth/login/google?returnTo=/%09/evil.example.com'
    );
    expect(startRes.status).toBe(302);

    const startUrl = new URL(startRes.headers.get('location')!);
    mocks.setNonce(startUrl.searchParams.get('nonce')!);
    const txCookie = extractCookiePair(startRes, 'vibespin_session_oauth');

    const callbackRes = await app.request(
      `/api/auth/callback/google?code=ok&state=${encodeURIComponent(startUrl.searchParams.get('state')!)}`,
      { headers: { Cookie: txCookie.pair } }
    );
    expect(callbackRes.status).toBe(302);
    expect(callbackRes.headers.get('location')).toBe('/');
  });

  it('sets and clears Apple tx cookie with SameSite=None; Secure on HTTPS publicUrl even when cookieSecure=false', async () => {
    const { app, mocks } = buildTestHarness({
      publicUrl: 'https://spin.example.com',
      cookieSecure: false,
      providers: {
        apple: { clientId: 'com.example.app', clientSecret: 'apple-sec' },
      },
    });

    const startRes = await app.request('/api/auth/login/apple');
    expect(startRes.status).toBe(302);

    const startUrl = new URL(startRes.headers.get('location')!);
    mocks.setNonce(startUrl.searchParams.get('nonce')!);
    const txCookie = extractCookiePair(startRes, 'vibespin_session_oauth');
    expect(txCookie.rawHeader).toContain('SameSite=None');
    expect(txCookie.rawHeader).toContain('Secure');

    const body = new URLSearchParams({
      code: 'apple-code',
      state: startUrl.searchParams.get('state')!,
    });
    const callbackRes = await app.request('/api/auth/callback/apple', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: txCookie.pair,
      },
      body: body.toString(),
    });
    expect(callbackRes.status).toBe(302);

    const clearedTx = getSetCookies(callbackRes).find((h) =>
      h.startsWith('vibespin_session_oauth=')
    );
    expect(clearedTx).toContain('Max-Age=0');
    expect(clearedTx).toContain('SameSite=None');
    expect(clearedTx).toContain('Secure');

    const sessionCookie = extractCookiePair(callbackRes, 'vibespin_session');
    expect(sessionCookie.rawHeader).not.toContain('Secure');
  });

  it('rotates existing session on successful callback', async () => {
    const { app, repository, mocks } = buildTestHarness({
      providers: {
        google: { clientId: 'g-id', clientSecret: 'g-sec' },
      },
    });

    // First login
    const start1 = await app.request('/api/auth/login/google');
    const url1 = new URL(start1.headers.get('location')!);
    mocks.setNonce(url1.searchParams.get('nonce')!);
    const tx1 = extractCookiePair(start1, 'vibespin_session_oauth');
    const cb1 = await app.request(
      `/api/auth/callback/google?code=c1&state=${encodeURIComponent(url1.searchParams.get('state')!)}`,
      { headers: { Cookie: tx1.pair } }
    );
    const session1 = extractCookiePair(cb1, 'vibespin_session');
    expect(repository.activeSessionCount()).toBe(1);

    // Second login while carrying the old session cookie
    const start2 = await app.request('/api/auth/login/google', {
      headers: { Cookie: session1.pair },
    });
    const url2 = new URL(start2.headers.get('location')!);
    mocks.setNonce(url2.searchParams.get('nonce')!);
    const tx2 = extractCookiePair(start2, 'vibespin_session_oauth');
    const cb2 = await app.request(
      `/api/auth/callback/google?code=c2&state=${encodeURIComponent(url2.searchParams.get('state')!)}`,
      { headers: { Cookie: `${tx2.pair}; ${session1.pair}` } }
    );
    expect(cb2.status).toBe(302);
    const session2 = extractCookiePair(cb2, 'vibespin_session');

    expect(session2.pair).not.toBe(session1.pair);
    expect(repository.activeSessionCount()).toBe(1);

    const oldSessionCheck = await app.request('/api/protected/profile', {
      headers: { Cookie: session1.pair },
    });
    expect(oldSessionCheck.status).toBe(401);

    const newSessionCheck = await app.request('/api/protected/profile', {
      headers: { Cookie: session2.pair },
    });
    expect(newSessionCheck.status).toBe(200);
  });

  it('keeps public endpoints working when session DB lookup throws, while protected routes fail closed', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { app, authService, repository } = buildTestHarness({
        nodeEnv: 'production',
        providers: {
          google: { clientId: 'g-id', clientSecret: 'g-sec' },
        },
      });

      const dbError = new Error('postgres connection lost');
      vi.spyOn(repository, 'findUserBySessionToken').mockRejectedValue(dbError);

      const cookieHeader = { Cookie: 'vibespin_session=existing-token' };

      // Public endpoints succeed without clearing cookie
      const providersRes = await app.request('/api/auth/providers', {
        headers: cookieHeader,
      });
      expect(providersRes.status).toBe(200);
      expect(await providersRes.json()).toEqual({ providers: ['google'] });
      expect(
        getSetCookies(providersRes).some((h) =>
          h.startsWith('vibespin_session=')
        )
      ).toBe(false);

      const meRes = await app.request('/api/auth/me', {
        headers: cookieHeader,
      });
      expect(meRes.status).toBe(200);
      expect(await meRes.json()).toEqual({
        authenticated: false,
        user: null,
        providers: ['google'],
      });
      expect(
        getSetCookies(meRes).some((h) => h.startsWith('vibespin_session='))
      ).toBe(false);

      const loginRes = await app.request('/api/auth/login/google', {
        headers: cookieHeader,
      });
      expect(loginRes.status).toBe(302);
      expect(
        getSetCookies(loginRes).some((h) => h.startsWith('vibespin_session='))
      ).toBe(false);

      const publicRes = await app.request('/api/public/optional', {
        headers: cookieHeader,
      });
      expect(publicRes.status).toBe(200);
      expect(await publicRes.json()).toEqual({ user: null });
      expect(
        getSetCookies(publicRes).some((h) => h.startsWith('vibespin_session='))
      ).toBe(false);

      // Protected route behind global optionalAuth fails closed with 503 and does not clear cookie
      const protectedRes = await app.request('/api/protected/profile', {
        headers: cookieHeader,
      });
      expect(protectedRes.status).toBe(503);
      expect(await protectedRes.json()).toEqual({
        error: 'Authentication service unavailable',
      });
      expect(
        getSetCookies(protectedRes).some((h) =>
          h.startsWith('vibespin_session=')
        )
      ).toBe(false);

      // Standalone requireAuth (without global optionalAuth) also fails closed with 503
      const standaloneApp = new Hono<AppEnv>();
      const protectedHandler = vi.fn((c) => c.json({ ok: true }));
      standaloneApp.get(
        '/secret',
        createRequireAuthMiddleware(authService, { nodeEnv: 'production' }),
        protectedHandler
      );
      const standaloneRes = await standaloneApp.request('/secret', {
        headers: cookieHeader,
      });
      expect(standaloneRes.status).toBe(503);
      expect(protectedHandler).not.toHaveBeenCalled();

      expect(errorSpy).toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('redirects cleanly with auth_error when provider returns an error', async () => {
    const { app } = buildTestHarness({
      providers: {
        google: { clientId: 'g-id', clientSecret: 'g-sec' },
      },
    });

    const startRes = await app.request('/api/auth/login/google?returnTo=/app');
    const txCookie = extractCookiePair(startRes, 'vibespin_session_oauth');

    const res = await app.request(
      '/api/auth/callback/google?error=access_denied',
      { headers: { Cookie: txCookie.pair } }
    );
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/app?auth_error=access_denied');
  });

  it('enforces 401 on protected routes, keeps public routes optional, and invalidates sessions on logout', async () => {
    let nowMs = 1_700_000_000_000;
    const { app, repository, mocks } = buildTestHarness({
      now: () => nowMs,
      providers: {
        google: { clientId: 'g-id', clientSecret: 'g-sec' },
      },
    });

    // Unauthenticated: protected rejects with 401, optional succeeds with user: null
    const unauthProtected = await app.request('/api/protected/profile');
    expect(unauthProtected.status).toBe(401);
    expect(await unauthProtected.json()).toEqual({ error: 'Unauthorized' });

    const unauthOptional = await app.request('/api/public/optional');
    expect(unauthOptional.status).toBe(200);
    expect(await unauthOptional.json()).toEqual({ user: null });

    // Sign in via Google
    const startRes = await app.request('/api/auth/login/google');
    const startUrl = new URL(startRes.headers.get('location')!);
    mocks.setNonce(startUrl.searchParams.get('nonce')!);
    const txCookie = extractCookiePair(startRes, 'vibespin_session_oauth');

    const callbackRes = await app.request(
      `/api/auth/callback/google?code=ok&state=${encodeURIComponent(startUrl.searchParams.get('state')!)}`,
      { headers: { Cookie: txCookie.pair } }
    );
    const sessionCookie = extractCookiePair(callbackRes, 'vibespin_session');

    // Authenticated: protected route succeeds
    const authProtected = await app.request('/api/protected/profile', {
      headers: { Cookie: sessionCookie.pair },
    });
    expect(authProtected.status).toBe(200);
    expect(await authProtected.json()).toMatchObject({
      user: { id: 'user-1', displayName: 'Google User' },
    });

    // Logout from disallowed Origin is blocked with 403
    const forbiddenLogout = await app.request('/api/auth/logout', {
      method: 'POST',
      headers: {
        Cookie: sessionCookie.pair,
        Origin: 'https://evil.example.com',
      },
    });
    expect(forbiddenLogout.status).toBe(403);
    expect(repository.activeSessionCount()).toBe(1);

    // Logout from allowed Origin invalidates session & clears cookie
    const logoutRes = await app.request('/api/auth/logout', {
      method: 'POST',
      headers: {
        Cookie: sessionCookie.pair,
        Origin: 'https://app.example.com',
      },
    });
    expect(logoutRes.status).toBe(200);
    expect(await logoutRes.json()).toEqual({ ok: true });
    expect(repository.activeSessionCount()).toBe(0);

    const clearedSession = getSetCookies(logoutRes).find((h) =>
      h.startsWith('vibespin_session=')
    );
    expect(clearedSession).toContain('Max-Age=0');

    // Reusing logged-out cookie returns 401 and clears stale cookie
    const afterLogout = await app.request('/api/protected/profile', {
      headers: { Cookie: sessionCookie.pair },
    });
    expect(afterLogout.status).toBe(401);
    const staleClear = getSetCookies(afterLogout).find((h) =>
      h.startsWith('vibespin_session=')
    );
    expect(staleClear).toContain('Max-Age=0');

    // Advance clock past TTL to verify expired session is rejected even if still in store
    const newSession = await repository.createSession('user-1', 60);
    nowMs += 61_000;
    const expiredRes = await app.request('/api/protected/profile', {
      headers: { Cookie: `vibespin_session=${newSession.token}` },
    });
    expect(expiredRes.status).toBe(401);
  });
});
