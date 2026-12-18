import { describe, expect, it } from 'vitest';
import { loadAuthConfig, loadConfig, loadDatabaseConfig } from './config.js';

describe('server config', () => {
  const baseEnv = {
    DATABASE_URL: 'postgres://vibespin:secret@localhost:5432/vibespin',
  };

  it('loads defaults when only DATABASE_URL is provided', () => {
    const config = loadConfig(baseEnv);

    expect(config).toEqual({
      nodeEnv: 'development',
      host: '0.0.0.0',
      port: 3001,
      corsOrigin: null,
      staticDir: null,
      autoMigrate: false,
      database: {
        url: 'postgres://vibespin:secret@localhost:5432/vibespin',
        poolMax: 10,
        idleTimeoutMs: 30_000,
        connectionTimeoutMs: 5_000,
        queryTimeoutMs: 5_000,
        ssl: false,
        sslRejectUnauthorized: true,
      },
      auth: {
        publicUrl: 'http://localhost:3001',
        postLoginRedirectUrl: '/',
        sessionCookieName: 'vibespin_session',
        sessionTtlSeconds: 2_592_000,
        cookieSecure: false,
        cookieSameSite: 'Lax',
        stateSecret: null,
        providers: {
          google: null,
          github: null,
          apple: null,
          meta: null,
        },
      },
    });
  });

  it('parses custom environment overrides', () => {
    const stateSecret = 'a'.repeat(40);
    const config = loadConfig({
      ...baseEnv,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: '8080',
      CORS_ORIGIN: 'https://spin.example.com',
      STATIC_DIR: '/app/build',
      AUTO_MIGRATE: 'true',
      DATABASE_POOL_MAX: '25',
      DATABASE_POOL_IDLE_TIMEOUT_MS: '60000',
      DATABASE_CONNECTION_TIMEOUT_MS: '10000',
      DATABASE_QUERY_TIMEOUT_MS: '8000',
      DATABASE_SSL: 'true',
      DATABASE_SSL_REJECT_UNAUTHORIZED: 'false',
      APP_PUBLIC_URL: 'https://spin.example.com/',
      AUTH_SUCCESS_REDIRECT_URL: '/wheels',
      SESSION_COOKIE_NAME: 'vs_sid',
      SESSION_TTL_SECONDS: '3600',
      COOKIE_SAME_SITE: 'strict',
      AUTH_STATE_SECRET: stateSecret,
      OIDC_GOOGLE_CLIENT_ID: 'google-id',
      OIDC_GOOGLE_CLIENT_SECRET: 'google-secret',
      OIDC_GITHUB_CLIENT_ID: 'github-id',
      OIDC_GITHUB_CLIENT_SECRET: 'github-secret',
      OIDC_APPLE_CLIENT_ID: 'com.example.vibespin',
      OIDC_APPLE_TEAM_ID: 'TEAM123456',
      OIDC_APPLE_KEY_ID: 'KEY1234567',
      OIDC_APPLE_PRIVATE_KEY:
        '-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----',
      OIDC_META_CLIENT_ID: 'meta-id',
      OIDC_META_CLIENT_SECRET: 'meta-secret',
    });

    expect(config).toEqual({
      nodeEnv: 'production',
      host: '127.0.0.1',
      port: 8080,
      corsOrigin: 'https://spin.example.com',
      staticDir: '/app/build',
      autoMigrate: true,
      database: {
        url: 'postgres://vibespin:secret@localhost:5432/vibespin',
        poolMax: 25,
        idleTimeoutMs: 60_000,
        connectionTimeoutMs: 10_000,
        queryTimeoutMs: 8_000,
        ssl: true,
        sslRejectUnauthorized: false,
      },
      auth: {
        publicUrl: 'https://spin.example.com',
        postLoginRedirectUrl: '/wheels',
        sessionCookieName: 'vs_sid',
        sessionTtlSeconds: 3600,
        cookieSecure: true,
        cookieSameSite: 'Strict',
        stateSecret,
        providers: {
          google: { clientId: 'google-id', clientSecret: 'google-secret' },
          github: { clientId: 'github-id', clientSecret: 'github-secret' },
          apple: {
            clientId: 'com.example.vibespin',
            teamId: 'TEAM123456',
            keyId: 'KEY1234567',
            privateKey:
              '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----',
          },
          meta: { clientId: 'meta-id', clientSecret: 'meta-secret' },
        },
      },
    });
  });

  it('throws when DATABASE_URL is missing or blank', () => {
    expect(() => loadDatabaseConfig({})).toThrow(/DATABASE_URL/);
    expect(() => loadDatabaseConfig({ DATABASE_URL: '   ' })).toThrow(
      /DATABASE_URL/
    );
  });

  it('validates PORT range and integer format', () => {
    expect(() => loadConfig({ ...baseEnv, PORT: 'abc' })).toThrow(/PORT/);
    expect(() => loadConfig({ ...baseEnv, PORT: '0' })).toThrow(/PORT/);
    expect(() => loadConfig({ ...baseEnv, PORT: '70000' })).toThrow(/PORT/);
  });

  it('validates NODE_ENV, booleans, and pool numbers', () => {
    expect(() => loadConfig({ ...baseEnv, NODE_ENV: 'staging' })).toThrow(
      /NODE_ENV/
    );
    expect(() => loadConfig({ ...baseEnv, DATABASE_SSL: 'maybe' })).toThrow(
      /DATABASE_SSL/
    );
    expect(() => loadConfig({ ...baseEnv, DATABASE_POOL_MAX: '0' })).toThrow(
      /DATABASE_POOL_MAX/
    );
    expect(() =>
      loadConfig({ ...baseEnv, DATABASE_QUERY_TIMEOUT_MS: '0' })
    ).toThrow(/DATABASE_QUERY_TIMEOUT_MS/);
  });

  it('validates OIDC auth configuration and rejects partial provider setups', () => {
    expect(() => loadAuthConfig({ OIDC_GOOGLE_CLIENT_ID: 'only-id' })).toThrow(
      /OIDC_GOOGLE_CLIENT_SECRET/
    );

    expect(() =>
      loadAuthConfig({ OIDC_GITHUB_CLIENT_SECRET: 'only-secret' })
    ).toThrow(/OIDC_GITHUB_CLIENT_ID/);

    expect(() =>
      loadAuthConfig({
        OIDC_APPLE_CLIENT_ID: 'com.example.app',
        OIDC_APPLE_TEAM_ID: 'TEAM123',
      })
    ).toThrow(/OIDC_APPLE_KEY_ID/);

    expect(
      loadAuthConfig({
        OIDC_APPLE_CLIENT_ID: 'com.example.app',
        OIDC_APPLE_CLIENT_SECRET: 'static-secret',
      }).providers.apple
    ).toEqual({
      clientId: 'com.example.app',
      clientSecret: 'static-secret',
    });

    expect(() =>
      loadAuthConfig({ COOKIE_SAME_SITE: 'None', COOKIE_SECURE: 'false' })
    ).toThrow(/COOKIE_SAME_SITE/);

    expect(() => loadAuthConfig({ AUTH_STATE_SECRET: 'too-short' })).toThrow(
      /AUTH_STATE_SECRET/
    );

    expect(() =>
      loadAuthConfig({ AUTH_SUCCESS_REDIRECT_URL: '//evil.example.com' })
    ).toThrow(/AUTH_SUCCESS_REDIRECT_URL/);

    expect(() =>
      loadAuthConfig({ AUTH_SUCCESS_REDIRECT_URL: '/\t/evil.example.com' })
    ).toThrow(/AUTH_SUCCESS_REDIRECT_URL/);

    expect(() =>
      loadAuthConfig({ AUTH_SUCCESS_REDIRECT_URL: '/foo\x00bar' })
    ).toThrow(/AUTH_SUCCESS_REDIRECT_URL/);

    expect(() =>
      loadAuthConfig({ AUTH_SUCCESS_REDIRECT_URL: '/foo\x1fbar' })
    ).toThrow(/AUTH_SUCCESS_REDIRECT_URL/);

    expect(() =>
      loadAuthConfig({ AUTH_SUCCESS_REDIRECT_URL: '/foo\x7fbar' })
    ).toThrow(/AUTH_SUCCESS_REDIRECT_URL/);

    expect(() =>
      loadAuthConfig({
        AUTH_SUCCESS_REDIRECT_URL: 'https://spin.example.com/\tapp',
      })
    ).toThrow(/AUTH_SUCCESS_REDIRECT_URL/);

    expect(() =>
      loadAuthConfig({ APP_PUBLIC_URL: 'ftp://invalid.example.com' })
    ).toThrow(/APP_PUBLIC_URL/);
  });
});
