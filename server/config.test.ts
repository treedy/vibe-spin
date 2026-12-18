import { describe, expect, it } from 'vitest';
import { loadConfig, loadDatabaseConfig } from './config.js';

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
    });
  });

  it('parses custom environment overrides', () => {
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
});
