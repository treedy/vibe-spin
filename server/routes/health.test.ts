import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { QueryResult } from 'pg';
import { createApp } from '../app.js';
import type { Queryable } from '../db/pool.js';
import type { HealthResponse } from './health.js';

function createMockDb(succeeds: boolean): Queryable {
  return {
    query: vi.fn(async () => {
      if (!succeeds) {
        throw new Error('connection refused');
      }
      return { rows: [{ '?column?': 1 }] } as unknown as QueryResult;
    }),
  };
}

describe('GET /api/health', () => {
  it('returns 200 ok when Postgres responds to SELECT 1', async () => {
    const db = createMockDb(true);
    const app = createApp({
      db,
      config: { corsOrigin: null, nodeEnv: 'test' },
    });

    const res = await app.request('/api/health');
    expect(res.status).toBe(200);

    const body = (await res.json()) as HealthResponse;
    expect(body.status).toBe('ok');
    expect(body.service).toBe('vibe-spin-api');
    expect(body.database).toBe('connected');
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
    expect(db.query).toHaveBeenCalledWith('SELECT 1');
  });

  it('returns 503 degraded when Postgres is unreachable', async () => {
    const db = createMockDb(false);
    const app = createApp({
      db,
      config: { corsOrigin: null, nodeEnv: 'test' },
    });

    const res = await app.request('/api/health');
    expect(res.status).toBe(503);

    const body = (await res.json()) as HealthResponse;
    expect(body.status).toBe('degraded');
    expect(body.service).toBe('vibe-spin-api');
    expect(body.database).toBe('disconnected');
  });

  it('returns 503 degraded when Postgres hangs past health check timeout', async () => {
    const hangingDb: Queryable = {
      query: vi.fn(() => new Promise<QueryResult>(() => {})),
    };
    const app = createApp({
      db: hangingDb,
      config: { corsOrigin: null, nodeEnv: 'test' },
      healthCheckTimeoutMs: 25,
    });

    const res = await app.request('/api/health');
    expect(res.status).toBe(503);

    const body = (await res.json()) as HealthResponse;
    expect(body.status).toBe('degraded');
    expect(body.database).toBe('disconnected');
  });

  it('returns 404 JSON for unknown routes', async () => {
    const db = createMockDb(true);
    const app = createApp({
      db,
      config: { corsOrigin: null, nodeEnv: 'test' },
    });

    const res = await app.request('/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not Found' });
  });

  it('applies CORS headers for allowed origins when configured', async () => {
    const db = createMockDb(true);
    const app = createApp({
      db,
      config: {
        corsOrigin: 'http://localhost:5173, https://spin.example.com',
        nodeEnv: 'test',
      },
    });

    const allowed = await app.request('/api/health', {
      headers: { Origin: 'http://localhost:5173' },
    });
    expect(allowed.headers.get('access-control-allow-origin')).toBe(
      'http://localhost:5173'
    );
    expect(allowed.headers.get('access-control-allow-credentials')).toBe(
      'true'
    );

    const disallowed = await app.request('/api/health', {
      headers: { Origin: 'https://evil.example.com' },
    });
    expect(disallowed.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('serves static SPA assets and index.html fallback without shadowing /api/*', async () => {
    const staticDir = await mkdtemp(join(tmpdir(), 'vibe-spin-static-'));
    try {
      await mkdir(join(staticDir, 'assets'), { recursive: true });
      await writeFile(
        join(staticDir, 'index.html'),
        '<!doctype html><h1>VibeSpin</h1>'
      );
      await writeFile(
        join(staticDir, 'assets', 'app.js'),
        'console.log("ok");'
      );

      const db = createMockDb(true);
      const app = createApp({
        db,
        config: { corsOrigin: null, nodeEnv: 'test', staticDir },
      });

      const rootRes = await app.request('/');
      expect(rootRes.status).toBe(200);
      expect(rootRes.headers.get('content-type')).toContain('text/html');
      expect(await rootRes.text()).toContain('VibeSpin');

      const assetRes = await app.request('/assets/app.js');
      expect(assetRes.status).toBe(200);
      expect(await assetRes.text()).toContain('console.log("ok")');

      const spaRes = await app.request('/wheels/team-lunch');
      expect(spaRes.status).toBe(200);
      expect(await spaRes.text()).toContain('VibeSpin');

      const healthRes = await app.request('/api/health');
      expect(healthRes.status).toBe(200);

      const apiNotFound = await app.request('/api/missing');
      expect(apiNotFound.status).toBe(404);
      expect(await apiNotFound.json()).toEqual({ error: 'Not Found' });
    } finally {
      await rm(staticDir, { recursive: true, force: true });
    }
  });
});
