import type { QueryResult } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import {
  AuthService,
  generateRandomToken,
  hashSessionToken,
  type AuthRepository,
  type AuthenticatedUser,
  type CreatedSession,
  type VerifiedOidcIdentity,
} from '../auth/index.js';
import { createDefaultAuthConfig, type AuthConfig } from '../config.js';
import type { Queryable } from '../db/pool.js';
import {
  DEFAULT_HISTORY_LIMIT,
  MAX_BATCH_SIZE,
  MAX_HISTORY_BODY_BYTES,
  MAX_HISTORY_LIMIT,
  MAX_ID_LENGTH,
  MAX_LABEL_LENGTH,
  deduplicateEntriesById,
  type HistoryRepository,
  type ListHistoryQuery,
  type ListHistoryResult,
  type SpinHistoryEntry,
  type UpsertBatchResult,
  type UpsertSingleResult,
} from '../history/index.js';

function createMockDb(): Queryable {
  return {
    query: vi.fn(async () => ({ rows: [{ '?column?': 1 }] }) as QueryResult),
  };
}

class InMemoryAuthRepository implements AuthRepository {
  private users = new Map<string, AuthenticatedUser>();
  private sessions = new Map<string, { userId: string; expiresAt: Date }>();

  seedUser(user: AuthenticatedUser): void {
    this.users.set(user.id, user);
  }

  async upsertUserFromIdentity(
    identity: VerifiedOidcIdentity
  ): Promise<AuthenticatedUser> {
    const id = `user-${identity.subject}`;
    const user: AuthenticatedUser = {
      id,
      displayName: identity.displayName,
      avatarUrl: identity.avatarUrl,
      email: identity.email,
      providers: [identity.provider],
    };
    this.users.set(id, user);
    return user;
  }

  async createSession(
    userId: string,
    ttlSeconds: number
  ): Promise<CreatedSession> {
    const token = generateRandomToken(32);
    const sessionId = hashSessionToken(token);
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    this.sessions.set(sessionId, { userId, expiresAt });
    return { token, sessionId, expiresAt };
  }

  async findUserBySessionToken(
    rawToken: string
  ): Promise<AuthenticatedUser | null> {
    const session = this.sessions.get(hashSessionToken(rawToken));
    if (!session || session.expiresAt.getTime() <= Date.now()) {
      return null;
    }
    return this.users.get(session.userId) ?? null;
  }

  async deleteSessionByToken(rawToken: string): Promise<void> {
    this.sessions.delete(hashSessionToken(rawToken));
  }

  async deleteExpiredSessions(): Promise<number> {
    return 0;
  }
}

class InMemoryHistoryRepository implements HistoryRepository {
  // Mirrors PRIMARY KEY (user_id, id) in spin_history
  private store = new Map<string, Map<string, SpinHistoryEntry>>();

  private getUserMap(userId: string): Map<string, SpinHistoryEntry> {
    let userMap = this.store.get(userId);
    if (!userMap) {
      userMap = new Map<string, SpinHistoryEntry>();
      this.store.set(userId, userMap);
    }
    return userMap;
  }

  private sortDesc(entries: SpinHistoryEntry[]): SpinHistoryEntry[] {
    return entries.sort((a, b) => {
      if (b.ts !== a.ts) {
        return b.ts - a.ts;
      }
      if (b.id > a.id) {
        return 1;
      }
      if (b.id < a.id) {
        return -1;
      }
      return 0;
    });
  }

  async listByUser(
    userId: string,
    query: ListHistoryQuery
  ): Promise<ListHistoryResult> {
    const all = this.sortDesc(Array.from(this.getUserMap(userId).values()));
    return {
      entries: all.slice(query.offset, query.offset + query.limit),
      total: all.length,
    };
  }

  async upsertEntry(
    userId: string,
    entry: SpinHistoryEntry
  ): Promise<UpsertSingleResult> {
    const userMap = this.getUserMap(userId);
    const created = !userMap.has(entry.id);
    userMap.set(entry.id, { ...entry });
    return { entry: { ...entry }, created };
  }

  async upsertEntries(
    userId: string,
    entries: readonly SpinHistoryEntry[]
  ): Promise<UpsertBatchResult> {
    const unique = deduplicateEntriesById(entries);
    if (unique.length === 0) {
      return { entries: [], synced: 0, inserted: 0, updated: 0 };
    }

    const userMap = this.getUserMap(userId);
    let inserted = 0;
    const saved: SpinHistoryEntry[] = [];

    for (const item of unique) {
      if (!userMap.has(item.id)) {
        inserted += 1;
      }
      const copy = { ...item };
      userMap.set(item.id, copy);
      saved.push(copy);
    }

    this.sortDesc(saved);

    return {
      entries: saved,
      synced: saved.length,
      inserted,
      updated: saved.length - inserted,
    };
  }

  async deleteEntryById(userId: string, id: string): Promise<boolean> {
    return this.getUserMap(userId).delete(id);
  }

  async clearByUser(userId: string): Promise<number> {
    const userMap = this.getUserMap(userId);
    const count = userMap.size;
    userMap.clear();
    return count;
  }

  countForUser(userId: string): number {
    return this.getUserMap(userId).size;
  }
}

function makeEntry(
  overrides: Partial<SpinHistoryEntry> = {}
): SpinHistoryEntry {
  return {
    id: 'entry-1',
    wheelName: 'Lunch Wheel',
    label: 'Ramen',
    color: '#e63946',
    ts: 1_700_000_000_000,
    ...overrides,
  };
}

async function buildHarness() {
  const db = createMockDb();
  const authRepository = new InMemoryAuthRepository();
  const historyRepository = new InMemoryHistoryRepository();
  const authConfig: AuthConfig = {
    ...createDefaultAuthConfig({ nodeEnv: 'test', port: 3001 }),
    stateSecret: 'test-auth-state-secret-at-least-32-chars!',
  };

  const authService = new AuthService(db, authConfig, {
    repository: authRepository,
  });

  const app = createApp({
    db,
    config: {
      corsOrigin: 'https://app.example.com',
      nodeEnv: 'test',
      auth: authConfig,
    },
    authService,
    historyRepository,
  });

  const createAuthenticatedCookie = async (userId: string, name: string) => {
    authRepository.seedUser({
      id: userId,
      displayName: name,
      avatarUrl: null,
      email: `${userId}@example.com`,
      providers: ['google'],
    });
    const session = await authRepository.createSession(userId, 3600);
    return `${authConfig.sessionCookieName}=${session.token}`;
  };

  const aliceCookie = await createAuthenticatedCookie('user-alice', 'Alice');
  const bobCookie = await createAuthenticatedCookie('user-bob', 'Bob');

  return {
    app,
    authRepository,
    historyRepository,
    aliceCookie,
    bobCookie,
  };
}

function jsonRequest(
  path: string,
  options: {
    method?: string;
    cookie?: string;
    body?: unknown;
    rawBody?: string;
  } = {}
): [string, RequestInit] {
  const headers: Record<string, string> = {};
  if (options.cookie) {
    headers.Cookie = options.cookie;
  }
  if (options.body !== undefined || options.rawBody !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const init: RequestInit = {
    method: options.method ?? 'GET',
    headers,
  };
  if (options.rawBody !== undefined) {
    init.body = options.rawBody;
  } else if (options.body !== undefined) {
    init.body = JSON.stringify(options.body);
  }
  return [path, init];
}

describe('Spin History API routes (/api/history)', () => {
  describe('authentication enforcement', () => {
    it('rejects unauthenticated requests with 401 and Cache-Control: no-store across all endpoints', async () => {
      const { app } = await buildHarness();

      const requests: Array<[string, RequestInit]> = [
        ['/api/history', { method: 'GET' }],
        jsonRequest('/api/history', { method: 'POST', body: makeEntry() }),
        jsonRequest('/api/history/sync', {
          method: 'POST',
          body: { entries: [makeEntry()] },
        }),
        ['/api/history/entry-1', { method: 'DELETE' }],
        ['/api/history', { method: 'DELETE' }],
      ];

      for (const [path, init] of requests) {
        const res = await app.request(path, init);
        expect(res.status).toBe(401);
        expect(res.headers.get('cache-control')).toBe('no-store');
        expect(await res.json()).toEqual({ error: 'Unauthorized' });
      }
    });

    it('rejects invalid or unknown session tokens with 401', async () => {
      const { app } = await buildHarness();

      const res = await app.request('/api/history', {
        headers: { Cookie: 'vibespin_session=forged-or-expired-token' },
      });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'Unauthorized' });
    });

    it('fails closed with 503 when session lookup throws a database error', async () => {
      const { app, authRepository, aliceCookie } = await buildHarness();
      vi.spyOn(authRepository, 'findUserBySessionToken').mockRejectedValue(
        new Error('db down')
      );

      const res = await app.request('/api/history', {
        headers: { Cookie: aliceCookie },
      });
      expect(res.status).toBe(503);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(await res.json()).toEqual({
        error: 'Authentication service unavailable',
      });
    });
  });

  describe('GET /api/history ordering and pagination', () => {
    it('returns an empty list with default pagination metadata for a new user', async () => {
      const { app, aliceCookie } = await buildHarness();

      const res = await app.request('/api/history', {
        headers: { Cookie: aliceCookie },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(await res.json()).toEqual({
        entries: [],
        total: 0,
        limit: DEFAULT_HISTORY_LIMIT,
        offset: 0,
        hasMore: false,
      });
    });

    it('orders entries by ts DESC (with deterministic id tie-breaker) and paginates accurately', async () => {
      const { app, aliceCookie } = await buildHarness();

      const syncRes = await app.request(
        ...jsonRequest('/api/history/sync', {
          method: 'POST',
          cookie: aliceCookie,
          body: {
            entries: [
              makeEntry({ id: 'e-1', label: 'Oldest', ts: 1000 }),
              makeEntry({ id: 'e-3', label: 'Tie A', ts: 2000 }),
              makeEntry({ id: 'e-4', label: 'Tie B', ts: 2000 }),
              makeEntry({ id: 'e-2', label: 'Newest', ts: 3000 }),
            ],
          },
        })
      );
      expect(syncRes.status).toBe(200);

      // Page 1
      const page1 = await app.request('/api/history?limit=2&offset=0', {
        headers: { Cookie: aliceCookie },
      });
      expect(page1.status).toBe(200);
      expect(await page1.json()).toEqual({
        entries: [
          makeEntry({ id: 'e-2', label: 'Newest', ts: 3000 }),
          makeEntry({ id: 'e-4', label: 'Tie B', ts: 2000 }),
        ],
        total: 4,
        limit: 2,
        offset: 0,
        hasMore: true,
      });

      // Page 2
      const page2 = await app.request('/api/history?limit=2&offset=2', {
        headers: { Cookie: aliceCookie },
      });
      expect(page2.status).toBe(200);
      expect(await page2.json()).toEqual({
        entries: [
          makeEntry({ id: 'e-3', label: 'Tie A', ts: 2000 }),
          makeEntry({ id: 'e-1', label: 'Oldest', ts: 1000 }),
        ],
        total: 4,
        limit: 2,
        offset: 2,
        hasMore: false,
      });

      // Offset beyond total
      const page3 = await app.request('/api/history?limit=2&offset=10', {
        headers: { Cookie: aliceCookie },
      });
      expect(page3.status).toBe(200);
      expect(await page3.json()).toEqual({
        entries: [],
        total: 4,
        limit: 2,
        offset: 10,
        hasMore: false,
      });
    });

    it('caps limit at MAX_HISTORY_LIMIT and rejects invalid query params with 400', async () => {
      const { app, aliceCookie } = await buildHarness();

      const cappedRes = await app.request(
        `/api/history?limit=${MAX_HISTORY_LIMIT + 250}`,
        { headers: { Cookie: aliceCookie } }
      );
      expect(cappedRes.status).toBe(200);
      const cappedBody = await cappedRes.json();
      expect(cappedBody.limit).toBe(MAX_HISTORY_LIMIT);

      for (const badQuery of [
        'limit=0',
        'limit=-5',
        'limit=abc',
        'limit=1.5',
        'offset=-1',
        'offset=nope',
      ]) {
        const res = await app.request(`/api/history?${badQuery}`, {
          headers: { Cookie: aliceCookie },
        });
        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
      }
    });
  });

  describe('POST /api/history and POST /api/history/sync upsert & deduplication', () => {
    it('creates a single entry via POST /api/history and deduplicates idempotently on retry', async () => {
      const { app, aliceCookie, historyRepository } = await buildHarness();
      const entry = makeEntry({ id: 'spin-uuid-1', ts: 1_700_000_001_000 });

      const first = await app.request(
        ...jsonRequest('/api/history', {
          method: 'POST',
          cookie: aliceCookie,
          body: entry,
        })
      );
      expect(first.status).toBe(201);
      expect(first.headers.get('cache-control')).toBe('no-store');
      expect(await first.json()).toEqual({ entry, created: true });
      expect(historyRepository.countForUser('user-alice')).toBe(1);

      // Idempotent retry of the same entry does not duplicate or error
      const retry = await app.request(
        ...jsonRequest('/api/history', {
          method: 'POST',
          cookie: aliceCookie,
          body: entry,
        })
      );
      expect(retry.status).toBe(200);
      expect(await retry.json()).toEqual({ entry, created: false });
      expect(historyRepository.countForUser('user-alice')).toBe(1);
    });

    it('supports batch upsert on both POST /api/history and POST /api/history/sync with intra-batch and cross-request deduplication', async () => {
      const { app, aliceCookie, historyRepository } = await buildHarness();

      const e1 = makeEntry({ id: 'id-1', label: 'A', ts: 1000 });
      const e2 = makeEntry({ id: 'id-2', label: 'B', ts: 2000 });
      const e3 = makeEntry({ id: 'id-3', label: 'C', ts: 3000 });

      // Seed via POST /api/history batch form with an intra-batch duplicate
      const batch1 = await app.request(
        ...jsonRequest('/api/history', {
          method: 'POST',
          cookie: aliceCookie,
          body: {
            entries: [
              e1,
              makeEntry({ id: 'id-2', label: 'B-old', ts: 1500 }),
              e2,
            ],
          },
        })
      );
      expect(batch1.status).toBe(200);
      expect(await batch1.json()).toEqual({
        entries: [e2, e1],
        synced: 2,
        inserted: 2,
        updated: 0,
      });
      expect(historyRepository.countForUser('user-alice')).toBe(2);

      // Offline retry / migration sync containing existing + new entries
      const batch2 = await app.request(
        ...jsonRequest('/api/history/sync', {
          method: 'POST',
          cookie: aliceCookie,
          body: {
            entries: [e1, e2, e3],
          },
        })
      );
      expect(batch2.status).toBe(200);
      expect(await batch2.json()).toEqual({
        entries: [e3, e2, e1],
        synced: 3,
        inserted: 1,
        updated: 2,
      });
      expect(historyRepository.countForUser('user-alice')).toBe(3);

      // Empty sync batch succeeds cleanly
      const emptySync = await app.request(
        ...jsonRequest('/api/history/sync', {
          method: 'POST',
          cookie: aliceCookie,
          body: { entries: [] },
        })
      );
      expect(emptySync.status).toBe(200);
      expect(await emptySync.json()).toEqual({
        entries: [],
        synced: 0,
        inserted: 0,
        updated: 0,
      });
    });
  });

  describe('DELETE /api/history/:id and DELETE /api/history', () => {
    it('deletes a single entry belonging to the authenticated user and returns 404 when missing', async () => {
      const { app, aliceCookie, historyRepository } = await buildHarness();

      await app.request(
        ...jsonRequest('/api/history/sync', {
          method: 'POST',
          cookie: aliceCookie,
          body: {
            entries: [
              makeEntry({ id: 'del-1', ts: 1000 }),
              makeEntry({ id: 'keep-1', ts: 2000 }),
            ],
          },
        })
      );

      const delRes = await app.request('/api/history/del-1', {
        method: 'DELETE',
        headers: { Cookie: aliceCookie },
      });
      expect(delRes.status).toBe(200);
      expect(await delRes.json()).toEqual({ deleted: true, id: 'del-1' });
      expect(historyRepository.countForUser('user-alice')).toBe(1);

      // Deleting the same entry again returns 404
      const missingRes = await app.request('/api/history/del-1', {
        method: 'DELETE',
        headers: { Cookie: aliceCookie },
      });
      expect(missingRes.status).toBe(404);
      expect(await missingRes.json()).toEqual({
        error: 'History entry not found',
        code: 'NOT_FOUND',
      });
    });

    it('clears all entries for the authenticated user', async () => {
      const { app, aliceCookie } = await buildHarness();

      await app.request(
        ...jsonRequest('/api/history/sync', {
          method: 'POST',
          cookie: aliceCookie,
          body: {
            entries: [
              makeEntry({ id: 'a-1', ts: 1000 }),
              makeEntry({ id: 'a-2', ts: 2000 }),
            ],
          },
        })
      );

      const clearRes = await app.request('/api/history', {
        method: 'DELETE',
        headers: { Cookie: aliceCookie },
      });
      expect(clearRes.status).toBe(200);
      expect(await clearRes.json()).toEqual({ deletedCount: 2 });

      const listRes = await app.request('/api/history', {
        headers: { Cookie: aliceCookie },
      });
      expect(await listRes.json()).toMatchObject({ entries: [], total: 0 });
    });
  });

  describe('strict payload validation', () => {
    it('returns 400 on malformed JSON bodies', async () => {
      const { app, aliceCookie } = await buildHarness();

      for (const path of ['/api/history', '/api/history/sync']) {
        const res = await app.request(
          ...jsonRequest(path, {
            method: 'POST',
            cookie: aliceCookie,
            rawBody: '{not valid json',
          })
        );
        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({ code: 'INVALID_JSON' });
      }
    });

    it('returns 400 on invalid single entry payloads', async () => {
      const { app, aliceCookie } = await buildHarness();

      const invalidBodies: unknown[] = [
        [],
        null,
        {},
        makeEntry({ id: '' }),
        makeEntry({ id: '   ' }),
        makeEntry({ id: 'x'.repeat(MAX_ID_LENGTH + 1) }),
        makeEntry({ wheelName: '' }),
        makeEntry({ label: 'x'.repeat(MAX_LABEL_LENGTH + 1) }),
        makeEntry({ color: '  ' }),
        { ...makeEntry(), ts: '1700000000000' },
        { ...makeEntry(), ts: 123.45 },
        { ...makeEntry(), ts: -10 },
        { ...makeEntry(), ts: null },
      ];

      for (const body of invalidBodies) {
        const res = await app.request(
          ...jsonRequest('/api/history', {
            method: 'POST',
            cookie: aliceCookie,
            body,
          })
        );
        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
      }
    });

    it('returns 400 on invalid sync batch payloads and oversized batches', async () => {
      const { app, aliceCookie } = await buildHarness();

      const oversized = Array.from({ length: MAX_BATCH_SIZE + 1 }, (_, i) =>
        makeEntry({ id: `id-${i}`, ts: 1000 + i })
      );

      const invalidBatches: unknown[] = [
        [],
        {},
        { entries: 'not-an-array' },
        { entries: [makeEntry(), { ...makeEntry(), label: '' }] },
        { entries: oversized },
      ];

      for (const body of invalidBatches) {
        const res = await app.request(
          ...jsonRequest('/api/history/sync', {
            method: 'POST',
            cookie: aliceCookie,
            body,
          })
        );
        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
      }
    });

    it('returns 400 on invalid DELETE :id parameter', async () => {
      const { app, aliceCookie } = await buildHarness();

      const tooLong = await app.request(
        `/api/history/${'a'.repeat(MAX_ID_LENGTH + 1)}`,
        {
          method: 'DELETE',
          headers: { Cookie: aliceCookie },
        }
      );
      expect(tooLong.status).toBe(400);
      expect(await tooLong.json()).toMatchObject({ code: 'VALIDATION_ERROR' });

      const encodedSpaces = await app.request('/api/history/%20%20', {
        method: 'DELETE',
        headers: { Cookie: aliceCookie },
      });
      expect(encodedSpaces.status).toBe(400);
      expect(await encodedSpaces.json()).toMatchObject({
        code: 'VALIDATION_ERROR',
      });
    });
  });

  describe('strict cross-user isolation', () => {
    it('isolates list, upsert, delete, and clear across users even when entry IDs collide', async () => {
      const { app, aliceCookie, bobCookie, historyRepository } =
        await buildHarness();

      const sharedId = 'shared-entry-id';
      const aliceEntry = makeEntry({
        id: sharedId,
        wheelName: 'Alice Wheel',
        label: 'Alice Prize',
        ts: 1_700_000_001_000,
      });
      const bobEntry = makeEntry({
        id: sharedId,
        wheelName: 'Bob Wheel',
        label: 'Bob Prize',
        ts: 1_700_000_002_000,
      });
      const bobOnlyEntry = makeEntry({
        id: 'bob-private-id',
        wheelName: 'Bob Wheel',
        label: 'Bob Secret',
        ts: 1_700_000_003_000,
      });

      // Both users create entries with the same ID (allowed by PK (user_id, id))
      const aPost = await app.request(
        ...jsonRequest('/api/history', {
          method: 'POST',
          cookie: aliceCookie,
          body: aliceEntry,
        })
      );
      expect(aPost.status).toBe(201);

      const bSync = await app.request(
        ...jsonRequest('/api/history/sync', {
          method: 'POST',
          cookie: bobCookie,
          body: { entries: [bobEntry, bobOnlyEntry] },
        })
      );
      expect(bSync.status).toBe(200);
      expect(await bSync.json()).toMatchObject({ synced: 2, inserted: 2 });

      // Alice only sees Alice's entry
      const aliceList = await app.request('/api/history', {
        headers: { Cookie: aliceCookie },
      });
      expect(await aliceList.json()).toMatchObject({
        entries: [aliceEntry],
        total: 1,
      });

      // Bob only sees Bob's entries
      const bobList = await app.request('/api/history', {
        headers: { Cookie: bobCookie },
      });
      expect(await bobList.json()).toMatchObject({
        entries: [bobOnlyEntry, bobEntry],
        total: 2,
      });

      // Alice cannot delete Bob's private entry -> 404, Bob's entry intact
      const crossDelete = await app.request('/api/history/bob-private-id', {
        method: 'DELETE',
        headers: { Cookie: aliceCookie },
      });
      expect(crossDelete.status).toBe(404);
      expect(historyRepository.countForUser('user-bob')).toBe(2);

      // Alice deleting sharedId only deletes Alice's copy, leaving Bob's untouched
      const aliceDeleteShared = await app.request(`/api/history/${sharedId}`, {
        method: 'DELETE',
        headers: { Cookie: aliceCookie },
      });
      expect(aliceDeleteShared.status).toBe(200);
      expect(historyRepository.countForUser('user-alice')).toBe(0);
      expect(historyRepository.countForUser('user-bob')).toBe(2);

      // Alice re-adds an entry, then clears her history -> Bob's history untouched
      await app.request(
        ...jsonRequest('/api/history', {
          method: 'POST',
          cookie: aliceCookie,
          body: aliceEntry,
        })
      );
      const aliceClear = await app.request('/api/history', {
        method: 'DELETE',
        headers: { Cookie: aliceCookie },
      });
      expect(aliceClear.status).toBe(200);
      expect(await aliceClear.json()).toEqual({ deletedCount: 1 });

      const bobAfterAliceClear = await app.request('/api/history', {
        headers: { Cookie: bobCookie },
      });
      expect(await bobAfterAliceClear.json()).toMatchObject({
        entries: [bobOnlyEntry, bobEntry],
        total: 2,
      });
    });
  });

  describe('payload size limits and CSRF hardening', () => {
    it('rejects oversized POST bodies (> MAX_HISTORY_BODY_BYTES) with 413 on /api/history and /api/history/sync', async () => {
      const { app, aliceCookie } = await buildHarness();
      const oversizedPayload = JSON.stringify({
        entries: [
          makeEntry({
            label: 'x'.repeat(MAX_HISTORY_BODY_BYTES + 1024),
          }),
        ],
      });

      for (const path of ['/api/history', '/api/history/sync']) {
        const res = await app.request(path, {
          method: 'POST',
          headers: {
            Cookie: aliceCookie,
            'Content-Type': 'application/json',
          },
          body: oversizedPayload,
        });
        expect(res.status).toBe(413);
        expect(res.headers.get('cache-control')).toBe('no-store');
        expect(await res.json()).toMatchObject({
          code: 'PAYLOAD_TOO_LARGE',
        });
      }
    });

    it('rejects non-JSON Content-Type on POST endpoints with 415 while accepting application/json with charset', async () => {
      const { app, aliceCookie } = await buildHarness();
      const entry = makeEntry({ id: 'ct-entry-1' });

      for (const path of ['/api/history', '/api/history/sync']) {
        const missingCt = await app.request(path, {
          method: 'POST',
          headers: { Cookie: aliceCookie },
          body: JSON.stringify(entry),
        });
        expect(missingCt.status).toBe(415);
        expect(await missingCt.json()).toMatchObject({
          code: 'UNSUPPORTED_MEDIA_TYPE',
        });

        const textPlain = await app.request(path, {
          method: 'POST',
          headers: {
            Cookie: aliceCookie,
            'Content-Type': 'text/plain',
          },
          body: JSON.stringify(entry),
        });
        expect(textPlain.status).toBe(415);
        expect(await textPlain.json()).toMatchObject({
          code: 'UNSUPPORTED_MEDIA_TYPE',
        });

        const formEncoded = await app.request(path, {
          method: 'POST',
          headers: {
            Cookie: aliceCookie,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: 'id=1&label=foo',
        });
        expect(formEncoded.status).toBe(415);
      }

      const jsonWithCharset = await app.request('/api/history', {
        method: 'POST',
        headers: {
          Cookie: aliceCookie,
          'Content-Type': 'application/json; charset=utf-8',
        },
        body: JSON.stringify(entry),
      });
      expect(jsonWithCharset.status).toBe(201);
    });

    it('rejects disallowed Origin headers on POST and DELETE with 403 while permitting configured origins', async () => {
      const { app, aliceCookie, historyRepository } = await buildHarness();
      const entry = makeEntry({ id: 'origin-entry-1' });

      // Disallowed origins blocked on POST and DELETE
      const blockedRequests: Array<[string, RequestInit]> = [
        [
          '/api/history',
          {
            method: 'POST',
            headers: {
              Cookie: aliceCookie,
              'Content-Type': 'application/json',
              Origin: 'https://evil.example.com',
            },
            body: JSON.stringify(entry),
          },
        ],
        [
          '/api/history/sync',
          {
            method: 'POST',
            headers: {
              Cookie: aliceCookie,
              'Content-Type': 'application/json',
              Origin: 'https://evil.example.com',
            },
            body: JSON.stringify({ entries: [entry] }),
          },
        ],
        [
          '/api/history/origin-entry-1',
          {
            method: 'DELETE',
            headers: {
              Cookie: aliceCookie,
              Origin: 'https://evil.example.com',
            },
          },
        ],
        [
          '/api/history',
          {
            method: 'DELETE',
            headers: {
              Cookie: aliceCookie,
              Origin: 'https://evil.example.com',
            },
          },
        ],
      ];

      for (const [path, init] of blockedRequests) {
        const res = await app.request(path, init);
        expect(res.status).toBe(403);
        expect(await res.json()).toMatchObject({ code: 'FORBIDDEN_ORIGIN' });
      }
      expect(historyRepository.countForUser('user-alice')).toBe(0);

      // Configured CORS origin is allowed
      const allowedPost = await app.request('/api/history', {
        method: 'POST',
        headers: {
          Cookie: aliceCookie,
          'Content-Type': 'application/json',
          Origin: 'https://app.example.com',
        },
        body: JSON.stringify(entry),
      });
      expect(allowedPost.status).toBe(201);

      const allowedDelete = await app.request('/api/history/origin-entry-1', {
        method: 'DELETE',
        headers: {
          Cookie: aliceCookie,
          Origin: 'https://app.example.com',
        },
      });
      expect(allowedDelete.status).toBe(200);
    });
  });
});
