import React from 'react';
import { renderHook, act, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { AuthProvider, useAuth } from '../context/AuthContext';
import type { AuthenticatedUser } from '../types/auth';
import {
  createClearOperation,
  createUpsertOperation,
  getUserHistoryCacheKey,
  getUserHistoryQueueKey,
  HISTORY_SYNC_BATCH_SIZE,
  LOCAL_HISTORY_STORAGE_KEY,
  MAX_LABEL_LENGTH,
  saveUserPendingQueue,
} from '../utils/historySync';
import { useSpinHistory, type SpinEntry } from './useSpinHistory';

function createJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeUser(
  overrides: Partial<AuthenticatedUser> = {}
): AuthenticatedUser {
  return {
    id: 'user-alice',
    displayName: 'Alice',
    avatarUrl: null,
    email: 'alice@example.com',
    providers: ['google'],
    ...overrides,
  };
}

function makeEntry(overrides: Partial<SpinEntry> = {}): SpinEntry {
  return {
    id: 'entry-1',
    wheelName: 'Lunch',
    label: 'Pizza',
    color: '#ff5733',
    ts: 1_700_000_000_000,
    ...overrides,
  };
}

function createAuthWrapper() {
  return function AuthWrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(AuthProvider, null, children);
  };
}

function setNavigatorOnline(online: boolean): void {
  Object.defineProperty(window.navigator, 'onLine', {
    configurable: true,
    value: online,
  });
}

function getRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
}

describe('useSpinHistory', () => {
  beforeEach(() => {
    localStorage.clear();
    setNavigatorOnline(true);
    vi.restoreAllMocks();
  });

  afterEach(() => {
    setNavigatorOnline(true);
    vi.restoreAllMocks();
  });

  describe('unauthenticated / local-only mode', () => {
    it('starts with empty history when localStorage is empty', () => {
      const { result } = renderHook(() => useSpinHistory());
      expect(result.current.history).toHaveLength(0);
      expect(result.current.syncStatus).toBe('local');
      expect(result.current.pendingCount).toBe(0);
    });

    it('adds a new entry and persists it to localStorage', () => {
      const { result } = renderHook(() => useSpinHistory());
      act(() => {
        result.current.addEntry({
          label: 'Pizza',
          color: '#ff5733',
          wheelName: 'Lunch',
        });
      });
      expect(result.current.history).toHaveLength(1);
      expect(result.current.history[0]!.label).toBe('Pizza');
      expect(result.current.history[0]!.color).toBe('#ff5733');
      expect(result.current.history[0]!.wheelName).toBe('Lunch');
      expect(result.current.history[0]!.id).toBeTruthy();
      expect(result.current.history[0]!.ts).toBeGreaterThan(0);

      const stored = JSON.parse(
        localStorage.getItem(LOCAL_HISTORY_STORAGE_KEY)!
      );
      expect(stored).toHaveLength(1);
      expect(stored[0].label).toBe('Pizza');
    });

    it('prepends new entries so newest is first', () => {
      const { result } = renderHook(() => useSpinHistory());
      act(() => {
        result.current.addEntry({
          label: 'First',
          color: '#aaa',
          wheelName: 'W',
        });
      });
      act(() => {
        result.current.addEntry({
          label: 'Second',
          color: '#bbb',
          wheelName: 'W',
        });
      });
      expect(result.current.history[0]!.label).toBe('Second');
      expect(result.current.history[1]!.label).toBe('First');
    });

    it('caps history at 200 entries', () => {
      const { result } = renderHook(() => useSpinHistory());
      act(() => {
        for (let i = 0; i < 205; i++) {
          result.current.addEntry({
            label: `Item ${i}`,
            color: '#fff',
            wheelName: 'W',
          });
        }
      });
      expect(result.current.history).toHaveLength(200);
    });

    it('deleteEntry removes a single entry locally without network calls', () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      localStorage.setItem(
        LOCAL_HISTORY_STORAGE_KEY,
        JSON.stringify([
          makeEntry({ id: 'e-1', label: 'A', ts: 2000 }),
          makeEntry({ id: 'e-2', label: 'B', ts: 1000 }),
        ])
      );

      const { result } = renderHook(() => useSpinHistory());
      act(() => {
        result.current.deleteEntry('e-1');
      });

      expect(result.current.history).toHaveLength(1);
      expect(result.current.history[0]!.id).toBe('e-2');
      const stored = JSON.parse(
        localStorage.getItem(LOCAL_HISTORY_STORAGE_KEY)!
      );
      expect(stored).toHaveLength(1);
      expect(stored[0].id).toBe('e-2');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('clearHistory wipes state and localStorage', () => {
      const { result } = renderHook(() => useSpinHistory());
      act(() => {
        result.current.addEntry({
          label: 'Pizza',
          color: '#ff5733',
          wheelName: 'Lunch',
        });
      });
      act(() => {
        result.current.clearHistory();
      });
      expect(result.current.history).toHaveLength(0);
      expect(localStorage.getItem(LOCAL_HISTORY_STORAGE_KEY)).toBeNull();
    });

    it('loads persisted history from localStorage on mount', () => {
      const stored = [
        {
          id: 'abc',
          label: 'Sushi',
          color: '#33ff57',
          wheelName: 'Lunch',
          ts: 1000,
        },
      ];
      localStorage.setItem(LOCAL_HISTORY_STORAGE_KEY, JSON.stringify(stored));

      const { result } = renderHook(() => useSpinHistory());
      expect(result.current.history).toHaveLength(1);
      expect(result.current.history[0]!.label).toBe('Sushi');
    });

    it('returns empty history if localStorage contains invalid JSON', () => {
      localStorage.setItem(LOCAL_HISTORY_STORAGE_KEY, 'not-valid-json');
      const { result } = renderHook(() => useSpinHistory());
      expect(result.current.history).toHaveLength(0);
    });

    it('makes no /api/history requests when AuthProvider resolves unauthenticated or unavailable', async () => {
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async (input) => {
          const url = getRequestUrl(input);
          if (url === '/api/auth/me') {
            return createJsonResponse({
              authenticated: false,
              user: null,
              providers: ['google'],
            });
          }
          throw new Error(`Unexpected request: ${url}`);
        });

      const { result } = renderHook(() => useSpinHistory(), {
        wrapper: createAuthWrapper(),
      });

      await waitFor(() => {
        expect(fetchSpy).toHaveBeenCalledWith(
          '/api/auth/me',
          expect.anything()
        );
      });

      act(() => {
        result.current.addEntry({
          label: 'Local Spin',
          color: '#123456',
          wheelName: 'Offline Wheel',
        });
      });

      expect(result.current.history).toHaveLength(1);
      expect(result.current.syncStatus).toBe('local');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('sign-in migration and deduplication', () => {
    it('migrates localStorage entries to POST /api/history/sync, merges with server without duplicates, and clears anonymous storage', async () => {
      const localOnly = makeEntry({
        id: 'local-1',
        label: 'Local Tacos',
        ts: 2000,
      });
      const sharedEntry = makeEntry({
        id: 'shared-1',
        label: 'Shared Ramen',
        ts: 1500,
      });
      const serverOnly = makeEntry({
        id: 'server-1',
        label: 'Server Sushi',
        ts: 3000,
      });

      // Include a duplicate in localStorage to verify client-side dedup too
      localStorage.setItem(
        LOCAL_HISTORY_STORAGE_KEY,
        JSON.stringify([localOnly, sharedEntry, sharedEntry])
      );

      const serverStore = new Map<string, SpinEntry>([
        [sharedEntry.id, sharedEntry],
        [serverOnly.id, serverOnly],
      ]);

      const syncPayloads: SpinEntry[][] = [];
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async (input, init) => {
          const url = getRequestUrl(input);
          const method = (init?.method ?? 'GET').toUpperCase();

          if (url === '/api/auth/me') {
            return createJsonResponse({
              authenticated: true,
              user: makeUser(),
              providers: ['google'],
            });
          }

          if (url === '/api/history/sync' && method === 'POST') {
            expect(init?.credentials).toBe('same-origin');
            expect(
              (init?.headers as Record<string, string>)['Content-Type']
            ).toBe('application/json');
            const parsed = JSON.parse(String(init?.body)) as {
              entries: SpinEntry[];
            };
            syncPayloads.push(parsed.entries);
            for (const item of parsed.entries) {
              serverStore.set(item.id, item);
            }
            const entries = Array.from(serverStore.values()).sort(
              (a, b) => b.ts - a.ts
            );
            return createJsonResponse({
              entries,
              synced: parsed.entries.length,
              inserted: 1,
              updated: 1,
            });
          }

          if (url.startsWith('/api/history?') && method === 'GET') {
            const entries = Array.from(serverStore.values()).sort(
              (a, b) => b.ts - a.ts
            );
            return createJsonResponse({
              entries,
              total: entries.length,
              limit: 200,
              offset: 0,
              hasMore: false,
            });
          }

          throw new Error(`Unexpected request: ${method} ${url}`);
        });

      const { result, unmount } = renderHook(() => useSpinHistory(), {
        wrapper: createAuthWrapper(),
      });

      await waitFor(() => {
        expect(result.current.syncStatus).toBe('synced');
      });

      // Uploaded deduplicated local entries once
      expect(syncPayloads).toHaveLength(1);
      expect(syncPayloads[0]!.map((e) => e.id)).toEqual([
        'local-1',
        'shared-1',
      ]);

      // Merged, deduplicated, sorted newest-first
      expect(result.current.history.map((e) => e.id)).toEqual([
        'server-1',
        'local-1',
        'shared-1',
      ]);
      expect(result.current.pendingCount).toBe(0);

      // Anonymous localStorage cleared after successful migration
      expect(localStorage.getItem(LOCAL_HISTORY_STORAGE_KEY)).toBeNull();

      // Remounting as the same user does NOT re-call POST /api/history/sync
      unmount();
      fetchSpy.mockClear();

      const remount = renderHook(() => useSpinHistory(), {
        wrapper: createAuthWrapper(),
      });

      await waitFor(() => {
        expect(remount.result.current.syncStatus).toBe('synced');
      });

      const syncCallsOnRemount = fetchSpy.mock.calls.filter(
        ([input]) => getRequestUrl(input) === '/api/history/sync'
      );
      expect(syncCallsOnRemount).toHaveLength(0);
      expect(remount.result.current.history.map((e) => e.id)).toEqual([
        'server-1',
        'local-1',
        'shared-1',
      ]);
    });

    it('chunks migration batches when localStorage exceeds server MAX_BATCH_SIZE (500)', async () => {
      const totalLocal = HISTORY_SYNC_BATCH_SIZE + 5;
      const localEntries: SpinEntry[] = Array.from(
        { length: totalLocal },
        (_, i) =>
          makeEntry({
            id: `bulk-${i}`,
            label: `Bulk ${i}`,
            ts: 1_700_000_000_000 + i,
          })
      );
      localStorage.setItem(
        LOCAL_HISTORY_STORAGE_KEY,
        JSON.stringify(localEntries)
      );

      const batchSizes: number[] = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        const method = (init?.method ?? 'GET').toUpperCase();

        if (url === '/api/auth/me') {
          return createJsonResponse({
            authenticated: true,
            user: makeUser(),
            providers: ['google'],
          });
        }
        if (url === '/api/history/sync' && method === 'POST') {
          const body = JSON.parse(String(init?.body)) as {
            entries: SpinEntry[];
          };
          batchSizes.push(body.entries.length);
          return createJsonResponse({
            entries: body.entries,
            synced: body.entries.length,
            inserted: body.entries.length,
            updated: 0,
          });
        }
        if (url.startsWith('/api/history?') && method === 'GET') {
          return createJsonResponse({
            entries: localEntries.slice(-200).reverse(),
            total: totalLocal,
            limit: 200,
            offset: 0,
            hasMore: true,
          });
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const { result } = renderHook(() => useSpinHistory(), {
        wrapper: createAuthWrapper(),
      });

      await waitFor(() => {
        expect(result.current.syncStatus).toBe('synced');
      });

      expect(batchSizes).toEqual([500, 5]);
      expect(localStorage.getItem(LOCAL_HISTORY_STORAGE_KEY)).toBeNull();
      expect(result.current.history).toHaveLength(200);
    });
  });

  describe('signed-in CRUD operations', () => {
    it('persists addEntry, deleteEntry (including 404 idempotency), and clearHistory to backend', async () => {
      const serverStore = new Map<string, SpinEntry>();
      const requests: Array<{ method: string; url: string }> = [];

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        requests.push({ method, url });

        if (url === '/api/auth/me') {
          return createJsonResponse({
            authenticated: true,
            user: makeUser(),
            providers: ['google'],
          });
        }
        if (url.startsWith('/api/history?') && method === 'GET') {
          return createJsonResponse({
            entries: Array.from(serverStore.values()),
            total: serverStore.size,
            limit: 200,
            offset: 0,
            hasMore: false,
          });
        }
        if (url === '/api/history' && method === 'POST') {
          const entry = JSON.parse(String(init?.body)) as SpinEntry;
          serverStore.set(entry.id, entry);
          return createJsonResponse({ entry, created: true }, 201);
        }
        if (url.startsWith('/api/history/') && method === 'DELETE') {
          const id = decodeURIComponent(url.slice('/api/history/'.length));
          const existed = serverStore.delete(id);
          if (!existed) {
            return createJsonResponse(
              { error: 'History entry not found', code: 'NOT_FOUND' },
              404
            );
          }
          return createJsonResponse({ deleted: true, id }, 200);
        }
        if (url === '/api/history' && method === 'DELETE') {
          const deletedCount = serverStore.size;
          serverStore.clear();
          return createJsonResponse({ deletedCount }, 200);
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const { result } = renderHook(() => useSpinHistory(), {
        wrapper: createAuthWrapper(),
      });

      await waitFor(() => {
        expect(result.current.syncStatus).toBe('synced');
      });

      // Add entry online
      act(() => {
        result.current.addEntry({
          label: 'Burrito',
          color: '#ff9900',
          wheelName: 'Lunch',
        });
      });

      await waitFor(() => {
        expect(result.current.syncStatus).toBe('synced');
        expect(serverStore.size).toBe(1);
      });
      const addedId = result.current.history[0]!.id;

      // Delete single entry online
      act(() => {
        result.current.deleteEntry(addedId);
      });

      await waitFor(() => {
        expect(result.current.syncStatus).toBe('synced');
        expect(serverStore.size).toBe(0);
      });
      expect(result.current.history).toHaveLength(0);

      // Deleting a non-existent id (404) is treated as idempotent success
      act(() => {
        result.current.deleteEntry('already-gone-id');
      });
      await waitFor(() => {
        expect(result.current.syncStatus).toBe('synced');
        expect(result.current.pendingCount).toBe(0);
      });

      // Add another entry and clear all
      act(() => {
        result.current.addEntry({
          label: 'Pasta',
          color: '#00aa88',
          wheelName: 'Dinner',
        });
      });
      await waitFor(() => {
        expect(serverStore.size).toBe(1);
      });

      act(() => {
        result.current.clearHistory();
      });
      await waitFor(() => {
        expect(result.current.syncStatus).toBe('synced');
        expect(serverStore.size).toBe(0);
      });
      expect(result.current.history).toHaveLength(0);
      expect(
        requests.some((r) => r.method === 'DELETE' && r.url === '/api/history')
      ).toBe(true);
    });
  });

  describe('offline queueing, ordering, reload persistence, and online reconciliation', () => {
    it('queues offline spins, survives remount, and reconciles with server on window online event', async () => {
      const serverStore = new Map<string, SpinEntry>([
        [
          'remote-1',
          makeEntry({ id: 'remote-1', label: 'Remote Spin', ts: 1_000 }),
        ],
      ]);
      let networkDown = false;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        const method = (init?.method ?? 'GET').toUpperCase();

        if (url === '/api/auth/me') {
          return createJsonResponse({
            authenticated: true,
            user: makeUser(),
            providers: ['google'],
          });
        }

        if (networkDown) {
          throw new TypeError('Failed to fetch');
        }

        if (url.startsWith('/api/history?') && method === 'GET') {
          const entries = Array.from(serverStore.values()).sort(
            (a, b) => b.ts - a.ts
          );
          return createJsonResponse({
            entries,
            total: entries.length,
            limit: 200,
            offset: 0,
            hasMore: false,
          });
        }
        if (url === '/api/history' && method === 'POST') {
          const entry = JSON.parse(String(init?.body)) as SpinEntry;
          serverStore.set(entry.id, entry);
          return createJsonResponse({ entry, created: true }, 201);
        }
        if (url === '/api/history/sync' && method === 'POST') {
          const body = JSON.parse(String(init?.body)) as {
            entries: SpinEntry[];
          };
          for (const item of body.entries) {
            serverStore.set(item.id, item);
          }
          return createJsonResponse({
            entries: body.entries,
            synced: body.entries.length,
            inserted: body.entries.length,
            updated: 0,
          });
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const firstMount = renderHook(() => useSpinHistory(), {
        wrapper: createAuthWrapper(),
      });

      await waitFor(() => {
        expect(firstMount.result.current.syncStatus).toBe('synced');
      });
      expect(firstMount.result.current.history.map((e) => e.id)).toEqual([
        'remote-1',
      ]);

      // Go offline and spin twice
      networkDown = true;
      setNavigatorOnline(false);
      act(() => {
        window.dispatchEvent(new Event('offline'));
      });

      let mockNow = 1_750_000_000_000;
      const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => {
        mockNow += 1_000;
        return mockNow;
      });

      act(() => {
        firstMount.result.current.addEntry({
          label: 'Offline One',
          color: '#111111',
          wheelName: 'Travel',
        });
      });
      act(() => {
        firstMount.result.current.addEntry({
          label: 'Offline Two',
          color: '#222222',
          wheelName: 'Travel',
        });
      });
      nowSpy.mockRestore();

      expect(firstMount.result.current.syncStatus).toBe('offline');
      expect(firstMount.result.current.pendingCount).toBe(2);
      expect(firstMount.result.current.history.map((e) => e.label)).toEqual([
        'Offline Two',
        'Offline One',
        'Remote Spin',
      ]);

      // Simulate page reload while still offline
      firstMount.unmount();

      // Another device adds a spin on the server while this browser is offline
      serverStore.set(
        'other-device',
        makeEntry({
          id: 'other-device',
          label: 'Other Device Spin',
          ts: Date.now() - 5000,
        })
      );

      const secondMount = renderHook(() => useSpinHistory(), {
        wrapper: createAuthWrapper(),
      });

      await waitFor(() => {
        expect(secondMount.result.current.syncStatus).toBe('offline');
      });
      expect(secondMount.result.current.pendingCount).toBe(2);
      expect(secondMount.result.current.history.map((e) => e.label)).toEqual([
        'Offline Two',
        'Offline One',
        'Remote Spin',
      ]);

      // Connectivity returns -> online event triggers automatic flush & reconciliation
      networkDown = false;
      setNavigatorOnline(true);
      act(() => {
        window.dispatchEvent(new Event('online'));
      });

      await waitFor(() => {
        expect(secondMount.result.current.syncStatus).toBe('synced');
      });

      expect(secondMount.result.current.pendingCount).toBe(0);
      expect(
        localStorage.getItem(getUserHistoryQueueKey('user-alice'))
      ).toBeNull();
      // Server now has both offline spins + both remote spins
      expect(serverStore.size).toBe(4);
      const labels = secondMount.result.current.history.map((e) => e.label);
      expect(labels).toContain('Offline One');
      expect(labels).toContain('Offline Two');
      expect(labels).toContain('Other Device Spin');
      expect(labels).toContain('Remote Spin');
    });

    it('preserves strict offline operation ordering: spin A -> clear -> spin B clears server before uploading B and never uploads A', async () => {
      const serverStore = new Map<string, SpinEntry>([
        ['old-1', makeEntry({ id: 'old-1', label: 'Old', ts: 1000 })],
      ]);
      const operationsExecuted: string[] = [];
      let networkDown = false;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        const method = (init?.method ?? 'GET').toUpperCase();

        if (url === '/api/auth/me') {
          return createJsonResponse({
            authenticated: true,
            user: makeUser(),
            providers: ['google'],
          });
        }
        if (networkDown) {
          throw new TypeError('Offline');
        }
        if (url.startsWith('/api/history?') && method === 'GET') {
          return createJsonResponse({
            entries: Array.from(serverStore.values()).sort(
              (a, b) => b.ts - a.ts
            ),
            total: serverStore.size,
            limit: 200,
            offset: 0,
            hasMore: false,
          });
        }
        if (url === '/api/history' && method === 'DELETE') {
          operationsExecuted.push('DELETE /api/history');
          serverStore.clear();
          return createJsonResponse({ deletedCount: 1 }, 200);
        }
        if (url === '/api/history' && method === 'POST') {
          const entry = JSON.parse(String(init?.body)) as SpinEntry;
          operationsExecuted.push(`POST ${entry.label}`);
          serverStore.set(entry.id, entry);
          return createJsonResponse({ entry, created: true }, 201);
        }
        if (url === '/api/history/sync' && method === 'POST') {
          const body = JSON.parse(String(init?.body)) as {
            entries: SpinEntry[];
          };
          for (const entry of body.entries) {
            operationsExecuted.push(`SYNC ${entry.label}`);
            serverStore.set(entry.id, entry);
          }
          return createJsonResponse({
            entries: body.entries,
            synced: body.entries.length,
            inserted: body.entries.length,
            updated: 0,
          });
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const { result } = renderHook(() => useSpinHistory(), {
        wrapper: createAuthWrapper(),
      });

      await waitFor(() => {
        expect(result.current.syncStatus).toBe('synced');
      });

      // Go offline: spin A -> clear -> spin B
      networkDown = true;
      setNavigatorOnline(false);

      act(() => {
        result.current.addEntry({
          label: 'Spin A',
          color: '#aaaaaa',
          wheelName: 'W',
        });
      });
      act(() => {
        result.current.clearHistory();
      });
      act(() => {
        result.current.addEntry({
          label: 'Spin B',
          color: '#bbbbbb',
          wheelName: 'W',
        });
      });

      expect(result.current.history.map((e) => e.label)).toEqual(['Spin B']);
      expect(result.current.pendingCount).toBe(2);

      // Reconnect
      networkDown = false;
      setNavigatorOnline(true);
      act(() => {
        window.dispatchEvent(new Event('online'));
      });

      await waitFor(() => {
        expect(result.current.syncStatus).toBe('synced');
      });

      expect(operationsExecuted).toEqual([
        'DELETE /api/history',
        'POST Spin B',
      ]);
      expect(Array.from(serverStore.values()).map((e) => e.label)).toEqual([
        'Spin B',
      ]);
      expect(result.current.history.map((e) => e.label)).toEqual(['Spin B']);
    });

    it('flushes previously failed offline mutations automatically on the next successful request even without an online event', async () => {
      const serverStore = new Map<string, SpinEntry>();
      let failHistoryCalls = false;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        const method = (init?.method ?? 'GET').toUpperCase();

        if (url === '/api/auth/me') {
          return createJsonResponse({
            authenticated: true,
            user: makeUser(),
            providers: ['google'],
          });
        }
        if (failHistoryCalls) {
          throw new TypeError('Temporary network failure');
        }
        if (url.startsWith('/api/history?') && method === 'GET') {
          return createJsonResponse({
            entries: Array.from(serverStore.values()).sort(
              (a, b) => b.ts - a.ts
            ),
            total: serverStore.size,
            limit: 200,
            offset: 0,
            hasMore: false,
          });
        }
        if (url === '/api/history/sync' && method === 'POST') {
          const body = JSON.parse(String(init?.body)) as {
            entries: SpinEntry[];
          };
          for (const item of body.entries) {
            serverStore.set(item.id, item);
          }
          return createJsonResponse({
            entries: body.entries,
            synced: body.entries.length,
            inserted: body.entries.length,
            updated: 0,
          });
        }
        if (url === '/api/history' && method === 'POST') {
          const entry = JSON.parse(String(init?.body)) as SpinEntry;
          serverStore.set(entry.id, entry);
          return createJsonResponse({ entry, created: true }, 201);
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const { result } = renderHook(() => useSpinHistory(), {
        wrapper: createAuthWrapper(),
      });

      await waitFor(() => {
        expect(result.current.syncStatus).toBe('synced');
      });

      // Transient network error on spin 1
      failHistoryCalls = true;
      act(() => {
        result.current.addEntry({
          label: 'Failed First',
          color: '#112233',
          wheelName: 'W',
        });
      });

      await waitFor(() => {
        expect(result.current.syncStatus).toBe('offline');
      });
      expect(result.current.pendingCount).toBe(1);

      // Network recovers silently; next spin flushes both in a batch
      failHistoryCalls = false;
      act(() => {
        result.current.addEntry({
          label: 'Succeeded Second',
          color: '#445566',
          wheelName: 'W',
        });
      });

      await waitFor(() => {
        expect(result.current.syncStatus).toBe('synced');
      });
      expect(result.current.pendingCount).toBe(0);
      expect(serverStore.size).toBe(2);
      expect(Array.from(serverStore.values()).map((e) => e.label)).toEqual(
        expect.arrayContaining(['Failed First', 'Succeeded Second'])
      );
    });
  });

  describe('401 auth errors, sign-out, and cross-user isolation', () => {
    it('keeps pending mutations queued on 401 and flushes them once auth returns', async () => {
      const serverStore = new Map<string, SpinEntry>();
      let unauthorized = false;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        const method = (init?.method ?? 'GET').toUpperCase();

        if (url === '/api/auth/me') {
          return createJsonResponse({
            authenticated: true,
            user: makeUser(),
            providers: ['google'],
          });
        }
        if (unauthorized) {
          return createJsonResponse({ error: 'Unauthorized' }, 401);
        }
        if (url.startsWith('/api/history?') && method === 'GET') {
          return createJsonResponse({
            entries: Array.from(serverStore.values()),
            total: serverStore.size,
            limit: 200,
            offset: 0,
            hasMore: false,
          });
        }
        if (url === '/api/history' && method === 'POST') {
          const entry = JSON.parse(String(init?.body)) as SpinEntry;
          serverStore.set(entry.id, entry);
          return createJsonResponse({ entry, created: true }, 201);
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const { result } = renderHook(() => useSpinHistory(), {
        wrapper: createAuthWrapper(),
      });

      await waitFor(() => {
        expect(result.current.syncStatus).toBe('synced');
      });

      unauthorized = true;
      act(() => {
        result.current.addEntry({
          label: 'Protected Spin',
          color: '#abcdef',
          wheelName: 'W',
        });
      });

      await waitFor(() => {
        expect(result.current.syncStatus).toBe('error');
      });
      expect(result.current.pendingCount).toBe(1);
      expect(result.current.history[0]!.label).toBe('Protected Spin');
      expect(
        localStorage.getItem(getUserHistoryQueueKey('user-alice'))
      ).not.toBeNull();

      // Session restored -> syncNow flushes queued spin
      unauthorized = false;
      await act(async () => {
        await result.current.syncNow();
      });

      expect(result.current.syncStatus).toBe('synced');
      expect(result.current.pendingCount).toBe(0);
      expect(serverStore.size).toBe(1);
    });

    it('isolates histories and pending queues when switching between users', async () => {
      const aliceServer = [
        makeEntry({ id: 'a-1', label: 'Alice Prize', ts: 2000 }),
      ];
      const bobServer = [
        makeEntry({ id: 'b-1', label: 'Bob Prize', ts: 3000 }),
      ];
      let currentUser = makeUser({ id: 'user-alice', displayName: 'Alice' });
      const bobPosts: SpinEntry[] = [];

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        const method = (init?.method ?? 'GET').toUpperCase();

        if (url === '/api/auth/me') {
          return createJsonResponse({
            authenticated: true,
            user: currentUser,
            providers: ['google'],
          });
        }
        if (url.startsWith('/api/history?') && method === 'GET') {
          const entries =
            currentUser.id === 'user-alice' ? aliceServer : bobServer;
          return createJsonResponse({
            entries,
            total: entries.length,
            limit: 200,
            offset: 0,
            hasMore: false,
          });
        }
        if (
          (url === '/api/history' || url === '/api/history/sync') &&
          method === 'POST'
        ) {
          if (currentUser.id === 'user-bob') {
            const parsed = JSON.parse(String(init?.body)) as
              | SpinEntry
              | { entries: SpinEntry[] };
            if ('entries' in parsed) {
              bobPosts.push(...parsed.entries);
            } else {
              bobPosts.push(parsed);
            }
          }
          return createJsonResponse(
            { entries: [], synced: 0, inserted: 0, updated: 0 },
            200
          );
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      // Mount as Alice, go offline, create a queued spin for Alice
      const aliceHook = renderHook(() => useSpinHistory(), {
        wrapper: createAuthWrapper(),
      });

      await waitFor(() => {
        expect(aliceHook.result.current.syncStatus).toBe('synced');
      });
      expect(aliceHook.result.current.history.map((e) => e.id)).toEqual([
        'a-1',
      ]);

      setNavigatorOnline(false);
      act(() => {
        aliceHook.result.current.addEntry({
          label: 'Alice Offline Secret',
          color: '#ff00ff',
          wheelName: 'Private',
        });
      });
      expect(aliceHook.result.current.pendingCount).toBe(1);
      aliceHook.unmount();

      // Switch to Bob online: Bob must NOT receive Alice's history or pending queue
      currentUser = makeUser({ id: 'user-bob', displayName: 'Bob' });
      setNavigatorOnline(true);

      const bobHook = renderHook(() => useSpinHistory(), {
        wrapper: createAuthWrapper(),
      });

      await waitFor(() => {
        expect(bobHook.result.current.syncStatus).toBe('synced');
      });

      expect(bobHook.result.current.history.map((e) => e.id)).toEqual(['b-1']);
      expect(bobPosts).toHaveLength(0);
      // Alice's queue remains preserved for Alice only
      expect(
        localStorage.getItem(getUserHistoryQueueKey('user-alice'))
      ).not.toBeNull();
    });

    it('clears signed-in server history on sign-out and ignores stale in-flight history responses', async () => {
      let resolveHistoryFetch: ((res: Response) => void) | null = null;
      let historyCallCount = 0;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        const method = (init?.method ?? 'GET').toUpperCase();

        if (url === '/api/auth/me') {
          return createJsonResponse({
            authenticated: true,
            user: makeUser(),
            providers: ['google'],
          });
        }
        if (url === '/api/auth/logout' && method === 'POST') {
          return createJsonResponse({ ok: true }, 200);
        }
        if (url.startsWith('/api/history?') && method === 'GET') {
          historyCallCount += 1;
          return new Promise<Response>((resolve) => {
            resolveHistoryFetch = resolve;
          });
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const { result } = renderHook(
        () => ({
          auth: useAuth(),
          spinHistory: useSpinHistory(),
        }),
        { wrapper: createAuthWrapper() }
      );

      await waitFor(() => {
        expect(result.current.auth.status).toBe('authenticated');
        expect(historyCallCount).toBe(1);
      });

      // Sign out while GET /api/history is still in-flight
      await act(async () => {
        await result.current.auth.logout();
      });

      expect(result.current.auth.status).toBe('unauthenticated');
      expect(result.current.spinHistory.syncStatus).toBe('local');
      expect(result.current.spinHistory.history).toHaveLength(0);

      // Resolve the stale in-flight response — it must be ignored
      await act(async () => {
        resolveHistoryFetch?.(
          createJsonResponse({
            entries: [
              makeEntry({ id: 'stale-1', label: 'Stale Secret', ts: 9999 }),
            ],
            total: 1,
            limit: 200,
            offset: 0,
            hasMore: false,
          })
        );
        await Promise.resolve();
      });

      expect(result.current.spinHistory.history).toHaveLength(0);
      expect(localStorage.getItem(LOCAL_HISTORY_STORAGE_KEY)).toBeNull();
    });

    it('clears per-user cached history on sign-out even when pending queue is non-empty, and never leaks during loading transitions', async () => {
      let resolveRefreshMe: ((res: Response) => void) | null = null;
      let meCalls = 0;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        const method = (init?.method ?? 'GET').toUpperCase();

        if (url === '/api/auth/me') {
          meCalls += 1;
          if (meCalls === 1) {
            return createJsonResponse({
              authenticated: true,
              user: makeUser(),
              providers: ['google'],
            });
          }
          return new Promise<Response>((resolve) => {
            resolveRefreshMe = resolve;
          });
        }
        if (url.startsWith('/api/history?') && method === 'GET') {
          return createJsonResponse({
            entries: [
              makeEntry({ id: 'secret-1', label: 'Alice Secret', ts: 5000 }),
            ],
            total: 1,
            limit: 200,
            offset: 0,
            hasMore: false,
          });
        }
        if (url === '/api/auth/logout' && method === 'POST') {
          return createJsonResponse({ ok: true }, 200);
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const { result } = renderHook(
        () => ({
          auth: useAuth(),
          spinHistory: useSpinHistory(),
        }),
        { wrapper: createAuthWrapper() }
      );

      await waitFor(() => {
        expect(result.current.spinHistory.syncStatus).toBe('synced');
      });

      // Go offline and queue a pending spin so queue is non-empty
      setNavigatorOnline(false);
      act(() => {
        result.current.spinHistory.addEntry({
          label: 'Queued Secret',
          color: '#ff00ff',
          wheelName: 'Private',
        });
      });
      expect(
        localStorage.getItem(getUserHistoryCacheKey('user-alice'))
      ).not.toBeNull();
      expect(
        localStorage.getItem(getUserHistoryQueueKey('user-alice'))
      ).not.toBeNull();

      // Trigger auth.refresh() (authenticated -> loading) and spin during loading
      act(() => {
        void result.current.auth.refresh();
      });
      await waitFor(() => {
        expect(result.current.auth.status).toBe('loading');
      });

      act(() => {
        result.current.spinHistory.addEntry({
          label: 'During Loading Spin',
          color: '#00ff00',
          wheelName: 'Public',
        });
      });

      // Anonymous localStorage MUST contain ONLY the spin made during loading,
      // never Alice's in-memory synced history
      const anonDuringLoading = JSON.parse(
        localStorage.getItem(LOCAL_HISTORY_STORAGE_KEY)!
      ) as SpinEntry[];
      expect(anonDuringLoading.map((e) => e.label)).toEqual([
        'During Loading Spin',
      ]);

      // Resolve refresh as unauthenticated (sign-out / expired)
      await act(async () => {
        resolveRefreshMe?.(
          createJsonResponse({
            authenticated: false,
            user: null,
            providers: ['google'],
          })
        );
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(result.current.auth.status).toBe('unauthenticated');
      });

      // Per-user cached history MUST be cleared even though pending queue exists
      expect(
        localStorage.getItem(getUserHistoryCacheKey('user-alice'))
      ).toBeNull();
      expect(
        localStorage.getItem(getUserHistoryQueueKey('user-alice'))
      ).not.toBeNull();
      expect(result.current.spinHistory.history.map((e) => e.label)).toEqual([
        'During Loading Spin',
      ]);
    });
  });

  describe('review-hardened edge cases', () => {
    it('drops non-retryable 400/415 single ops and bisects 400/413 batches so valid entries still sync', async () => {
      const uploaded: string[] = [];
      localStorage.setItem(
        LOCAL_HISTORY_STORAGE_KEY,
        JSON.stringify([
          makeEntry({ id: 'good-1', label: 'Good 1', ts: 1000 }),
          makeEntry({ id: 'poison-400', label: 'Poison', ts: 2000 }),
          makeEntry({ id: 'good-2', label: 'Good 2', ts: 3000 }),
        ])
      );

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        const method = (init?.method ?? 'GET').toUpperCase();

        if (url === '/api/auth/me') {
          return createJsonResponse({
            authenticated: true,
            user: makeUser(),
            providers: ['google'],
          });
        }
        if (url === '/api/history/sync' && method === 'POST') {
          const body = JSON.parse(String(init?.body)) as {
            entries: SpinEntry[];
          };
          if (body.entries.some((e) => e.id === 'poison-400')) {
            return createJsonResponse(
              { error: 'Invalid entry', code: 'VALIDATION_ERROR' },
              400
            );
          }
          for (const e of body.entries) {
            uploaded.push(e.id);
          }
          return createJsonResponse({
            entries: body.entries,
            synced: body.entries.length,
            inserted: body.entries.length,
            updated: 0,
          });
        }
        if (url === '/api/history' && method === 'POST') {
          const entry = JSON.parse(String(init?.body)) as SpinEntry;
          if (entry.label === 'Bad Single') {
            return createJsonResponse({ error: 'Unsupported Media Type' }, 415);
          }
          uploaded.push(entry.id);
          return createJsonResponse({ entry, created: true }, 201);
        }
        if (url.startsWith('/api/history?') && method === 'GET') {
          return createJsonResponse({
            entries: uploaded.map((id, idx) =>
              makeEntry({ id, label: id, ts: 1000 + idx })
            ),
            total: uploaded.length,
            limit: 200,
            offset: 0,
            hasMore: false,
          });
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const { result } = renderHook(() => useSpinHistory(), {
        wrapper: createAuthWrapper(),
      });

      await waitFor(() => {
        expect(result.current.syncStatus).toBe('synced');
      });

      // Bisection uploaded both valid entries and dropped only poison-400
      expect(uploaded).toEqual(['good-1', 'good-2']);
      expect(localStorage.getItem(LOCAL_HISTORY_STORAGE_KEY)).toBeNull();
      expect(result.current.pendingCount).toBe(0);

      // Non-retryable 415 on a single op drops it without blocking the next op
      act(() => {
        result.current.addEntry({
          label: 'Bad Single',
          color: '#111',
          wheelName: 'W',
        });
      });
      await waitFor(() => {
        expect(result.current.syncStatus).toBe('synced');
        expect(result.current.pendingCount).toBe(0);
      });

      act(() => {
        result.current.addEntry({
          label: 'Subsequent Good',
          color: '#222',
          wheelName: 'W',
        });
      });
      await waitFor(() => {
        expect(uploaded).toHaveLength(3);
        expect(result.current.syncStatus).toBe('synced');
      });
    });

    it('keeps pending queue on retryable 5xx failure and recovers when server becomes healthy', async () => {
      const serverStore = new Map<string, SpinEntry>();
      let serverDown = false;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        const method = (init?.method ?? 'GET').toUpperCase();

        if (url === '/api/auth/me') {
          return createJsonResponse({
            authenticated: true,
            user: makeUser(),
            providers: ['google'],
          });
        }
        if (serverDown) {
          return createJsonResponse({ error: 'Internal Server Error' }, 503);
        }
        if (url.startsWith('/api/history?') && method === 'GET') {
          return createJsonResponse({
            entries: Array.from(serverStore.values()),
            total: serverStore.size,
            limit: 200,
            offset: 0,
            hasMore: false,
          });
        }
        if (url === '/api/history' && method === 'POST') {
          const entry = JSON.parse(String(init?.body)) as SpinEntry;
          serverStore.set(entry.id, entry);
          return createJsonResponse({ entry, created: true }, 201);
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const { result } = renderHook(() => useSpinHistory(), {
        wrapper: createAuthWrapper(),
      });

      await waitFor(() => {
        expect(result.current.syncStatus).toBe('synced');
      });

      serverDown = true;
      act(() => {
        result.current.addEntry({
          label: 'During 503',
          color: '#ff0000',
          wheelName: 'W',
        });
      });

      await waitFor(() => {
        expect(result.current.syncStatus).toBe('error');
      });
      expect(result.current.pendingCount).toBe(1);

      serverDown = false;
      await act(async () => {
        await result.current.syncNow();
      });

      expect(result.current.syncStatus).toBe('synced');
      expect(result.current.pendingCount).toBe(0);
      expect(serverStore.size).toBe(1);
    });

    it('preserves remaining migration entries on partial chunk failure and avoids infinite loop if storage writes fail', async () => {
      const totalLocal = HISTORY_SYNC_BATCH_SIZE + 3;
      const localEntries: SpinEntry[] = Array.from(
        { length: totalLocal },
        (_, i) =>
          makeEntry({
            id: `partial-${i}`,
            label: `Partial ${i}`,
            ts: 1_700_000_000_000 + i,
          })
      );
      localStorage.setItem(
        LOCAL_HISTORY_STORAGE_KEY,
        JSON.stringify(localEntries)
      );

      let syncCall = 0;
      const uploadedBatches: number[] = [];

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        const method = (init?.method ?? 'GET').toUpperCase();

        if (url === '/api/auth/me') {
          return createJsonResponse({
            authenticated: true,
            user: makeUser(),
            providers: ['google'],
          });
        }
        if (url === '/api/history/sync' && method === 'POST') {
          syncCall += 1;
          const body = JSON.parse(String(init?.body)) as {
            entries: SpinEntry[];
          };
          if (syncCall === 2) {
            return createJsonResponse({ error: 'Temporary outage' }, 503);
          }
          uploadedBatches.push(body.entries.length);
          return createJsonResponse({
            entries: body.entries,
            synced: body.entries.length,
            inserted: body.entries.length,
            updated: 0,
          });
        }
        if (url.startsWith('/api/history?') && method === 'GET') {
          return createJsonResponse({
            entries: localEntries.slice(-200).reverse(),
            total: totalLocal,
            limit: 200,
            offset: 0,
            hasMore: true,
          });
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const { result } = renderHook(() => useSpinHistory(), {
        wrapper: createAuthWrapper(),
      });

      await waitFor(() => {
        expect(result.current.syncStatus).toBe('error');
      });

      // Chunk 1 (500) succeeded and was removed; only the remaining 3 stay in localStorage
      expect(uploadedBatches).toEqual([500]);
      const remaining = JSON.parse(
        localStorage.getItem(LOCAL_HISTORY_STORAGE_KEY)!
      ) as SpinEntry[];
      expect(remaining).toHaveLength(3);
      expect(result.current.pendingCount).toBe(3);

      // Retry syncs only the remaining 3 entries
      await act(async () => {
        await result.current.syncNow();
      });

      expect(result.current.syncStatus).toBe('synced');
      expect(uploadedBatches).toEqual([500, 3]);
      expect(localStorage.getItem(LOCAL_HISTORY_STORAGE_KEY)).toBeNull();
    });

    it('drains queued clear BEFORE migrating newer signed-out spins so newer spins are preserved', async () => {
      // Simulate Alice having a failed queued `clear` from earlier, plus a newer anonymous spin
      saveUserPendingQueue('user-alice', [createClearOperation()]);
      const newerLocalSpin = makeEntry({
        id: 'post-clear-anon',
        label: 'Signed Out Spin',
        ts: 9_000,
      });
      localStorage.setItem(
        LOCAL_HISTORY_STORAGE_KEY,
        JSON.stringify([newerLocalSpin])
      );

      const serverStore = new Map<string, SpinEntry>([
        [
          'ancient-1',
          makeEntry({ id: 'ancient-1', label: 'Ancient', ts: 1000 }),
        ],
      ]);
      const opsOrder: string[] = [];

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        const method = (init?.method ?? 'GET').toUpperCase();

        if (url === '/api/auth/me') {
          return createJsonResponse({
            authenticated: true,
            user: makeUser(),
            providers: ['google'],
          });
        }
        if (url === '/api/history' && method === 'DELETE') {
          opsOrder.push('DELETE /api/history');
          serverStore.clear();
          return createJsonResponse({ deletedCount: 1 }, 200);
        }
        if (url === '/api/history/sync' && method === 'POST') {
          const body = JSON.parse(String(init?.body)) as {
            entries: SpinEntry[];
          };
          opsOrder.push(`SYNC ${body.entries.map((e) => e.id).join(',')}`);
          for (const e of body.entries) {
            serverStore.set(e.id, e);
          }
          return createJsonResponse({
            entries: body.entries,
            synced: body.entries.length,
            inserted: body.entries.length,
            updated: 0,
          });
        }
        if (url.startsWith('/api/history?') && method === 'GET') {
          const entries = Array.from(serverStore.values());
          return createJsonResponse({
            entries,
            total: entries.length,
            limit: 200,
            offset: 0,
            hasMore: false,
          });
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const { result } = renderHook(() => useSpinHistory(), {
        wrapper: createAuthWrapper(),
      });

      await waitFor(() => {
        expect(result.current.syncStatus).toBe('synced');
      });

      expect(opsOrder).toEqual(['DELETE /api/history', 'SYNC post-clear-anon']);
      expect(Array.from(serverStore.keys())).toEqual(['post-clear-anon']);
      expect(result.current.history.map((e) => e.id)).toEqual([
        'post-clear-anon',
      ]);
    });

    it('recovers automatically from auth.status === unavailable on window online event', async () => {
      let backendOnline = false;
      const serverStore = new Map<string, SpinEntry>();

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        const method = (init?.method ?? 'GET').toUpperCase();

        if (!backendOnline) {
          throw new TypeError('Offline');
        }
        if (url === '/api/auth/me') {
          return createJsonResponse({
            authenticated: true,
            user: makeUser(),
            providers: ['google'],
          });
        }
        if (url === '/api/history/sync' && method === 'POST') {
          const body = JSON.parse(String(init?.body)) as {
            entries: SpinEntry[];
          };
          for (const e of body.entries) {
            serverStore.set(e.id, e);
          }
          return createJsonResponse({
            entries: body.entries,
            synced: body.entries.length,
            inserted: body.entries.length,
            updated: 0,
          });
        }
        if (url.startsWith('/api/history?') && method === 'GET') {
          const entries = Array.from(serverStore.values());
          return createJsonResponse({
            entries,
            total: entries.length,
            limit: 200,
            offset: 0,
            hasMore: false,
          });
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const { result } = renderHook(
        () => ({
          auth: useAuth(),
          spinHistory: useSpinHistory(),
        }),
        { wrapper: createAuthWrapper() }
      );

      await waitFor(() => {
        expect(result.current.auth.status).toBe('unavailable');
      });

      // Spin while auth is unavailable -> stored in anonymous localStorage
      act(() => {
        result.current.spinHistory.addEntry({
          label: 'Offline Boot Spin',
          color: '#123456',
          wheelName: 'W',
        });
      });
      expect(result.current.spinHistory.history).toHaveLength(1);

      // Connectivity returns -> online event calls auth.refresh() -> authenticates & migrates
      backendOnline = true;
      act(() => {
        window.dispatchEvent(new Event('online'));
      });

      await waitFor(() => {
        expect(result.current.auth.status).toBe('authenticated');
        expect(result.current.spinHistory.syncStatus).toBe('synced');
      });

      expect(serverStore.size).toBe(1);
      expect(Array.from(serverStore.values())[0]!.label).toBe(
        'Offline Boot Spin'
      );
      expect(localStorage.getItem(LOCAL_HISTORY_STORAGE_KEY)).toBeNull();
    });

    it('triggers auth.refresh() once on 401 while preserving pending queue without looping', async () => {
      let authMeCount = 0;
      let sessionValid = true;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        const method = (init?.method ?? 'GET').toUpperCase();

        if (url === '/api/auth/me') {
          authMeCount += 1;
          return createJsonResponse({
            authenticated: sessionValid,
            user: sessionValid ? makeUser() : null,
            providers: ['google'],
          });
        }
        if (url.startsWith('/api/history?') && method === 'GET') {
          return createJsonResponse({
            entries: [],
            total: 0,
            limit: 200,
            offset: 0,
            hasMore: false,
          });
        }
        if (url === '/api/history' && method === 'POST') {
          return createJsonResponse({ error: 'Unauthorized' }, 401);
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const { result } = renderHook(
        () => ({
          auth: useAuth(),
          spinHistory: useSpinHistory(),
        }),
        { wrapper: createAuthWrapper() }
      );

      await waitFor(() => {
        expect(result.current.spinHistory.syncStatus).toBe('synced');
      });
      expect(authMeCount).toBe(1);

      // Session expires on backend; next spin gets 401 -> refreshes auth -> transitions unauthenticated
      sessionValid = false;
      act(() => {
        result.current.spinHistory.addEntry({
          label: 'Expired Session Spin',
          color: '#abcdef',
          wheelName: 'W',
        });
      });

      await waitFor(() => {
        expect(result.current.auth.status).toBe('unauthenticated');
      });

      expect(authMeCount).toBe(2);
      // Pending spin is preserved in user-alice's queue for when they sign back in
      expect(
        localStorage.getItem(getUserHistoryQueueKey('user-alice'))
      ).toContain('Expired Session Spin');
    });

    it('sanitizes empty, whitespace, and >200-char labels both signed out and signed in', async () => {
      const { result: localHook } = renderHook(() => useSpinHistory());
      act(() => {
        localHook.current.addEntry({
          label: '   ',
          wheelName: '',
          color: '',
        });
        localHook.current.addEntry({
          label: 'Z'.repeat(250),
          wheelName: 'Lunch',
          color: '#ff0000',
        });
      });

      expect(localHook.current.history[1]!.label).toBe('Untitled');
      expect(localHook.current.history[1]!.wheelName).toBe('Untitled Wheel');
      expect(localHook.current.history[0]!.label).toHaveLength(
        MAX_LABEL_LENGTH
      );

      // Also verify signed-in POST receives sanitized payload
      const posted: SpinEntry[] = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url === '/api/auth/me') {
          return createJsonResponse({
            authenticated: true,
            user: makeUser(),
            providers: ['google'],
          });
        }
        if (url === '/api/history/sync' && method === 'POST') {
          const body = JSON.parse(String(init?.body)) as {
            entries: SpinEntry[];
          };
          posted.push(...body.entries);
          return createJsonResponse({
            entries: body.entries,
            synced: body.entries.length,
            inserted: body.entries.length,
            updated: 0,
          });
        }
        if (url.startsWith('/api/history?') && method === 'GET') {
          return createJsonResponse({
            entries: posted,
            total: posted.length,
            limit: 200,
            offset: 0,
            hasMore: false,
          });
        }
        if (url === '/api/history' && method === 'POST') {
          const entry = JSON.parse(String(init?.body)) as SpinEntry;
          posted.push(entry);
          return createJsonResponse({ entry, created: true }, 201);
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const { result: signedInHook } = renderHook(() => useSpinHistory(), {
        wrapper: createAuthWrapper(),
      });

      await waitFor(() => {
        expect(signedInHook.current.syncStatus).toBe('synced');
      });

      act(() => {
        signedInHook.current.addEntry({
          label: '   ',
          wheelName: '   ',
          color: '#00ff00',
        });
      });

      await waitFor(() => {
        expect(posted).toHaveLength(3);
      });
      expect(posted[2]!.label).toBe('Untitled');
      expect(posted[2]!.wheelName).toBe('Untitled Wheel');
    });

    it('merges concurrent multi-tab queue writes without clobbering and syncs on storage event', async () => {
      const serverStore = new Map<string, SpinEntry>();

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url === '/api/auth/me') {
          return createJsonResponse({
            authenticated: true,
            user: makeUser(),
            providers: ['google'],
          });
        }
        if (url.startsWith('/api/history?') && method === 'GET') {
          return createJsonResponse({
            entries: Array.from(serverStore.values()),
            total: serverStore.size,
            limit: 200,
            offset: 0,
            hasMore: false,
          });
        }
        if (url === '/api/history/sync' && method === 'POST') {
          const body = JSON.parse(String(init?.body)) as {
            entries: SpinEntry[];
          };
          for (const e of body.entries) {
            serverStore.set(e.id, e);
          }
          return createJsonResponse({
            entries: body.entries,
            synced: body.entries.length,
            inserted: body.entries.length,
            updated: 0,
          });
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const { result } = renderHook(() => useSpinHistory(), {
        wrapper: createAuthWrapper(),
      });

      await waitFor(() => {
        expect(result.current.syncStatus).toBe('synced');
      });

      // Go offline; simulate another tab adding an op directly to localStorage
      setNavigatorOnline(false);
      const otherTabOp = createUpsertOperation(
        makeEntry({ id: 'other-tab-1', label: 'Other Tab Spin', ts: 5000 })
      );
      saveUserPendingQueue('user-alice', [otherTabOp]);

      // Current tab adds its own offline spin — must NOT clobber otherTabOp
      act(() => {
        result.current.addEntry({
          label: 'This Tab Spin',
          color: '#abcdef',
          wheelName: 'W',
        });
      });

      expect(result.current.pendingCount).toBe(2);

      // Simulate storage event notifying current tab of updates
      act(() => {
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: getUserHistoryQueueKey('user-alice'),
          })
        );
      });

      expect(result.current.history.map((e) => e.label)).toEqual(
        expect.arrayContaining(['Other Tab Spin', 'This Tab Spin'])
      );

      // Come back online -> both tabs' spins upload cleanly
      setNavigatorOnline(true);
      act(() => {
        window.dispatchEvent(new Event('online'));
      });

      await waitFor(() => {
        expect(result.current.syncStatus).toBe('synced');
      });
      expect(serverStore.size).toBe(2);
    });

    it('syncNow awaits an in-flight flush and its queued rerun before resolving', async () => {
      let resolveFirstGet: ((res: Response) => void) | null = null;
      let getCount = 0;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url === '/api/auth/me') {
          return createJsonResponse({
            authenticated: true,
            user: makeUser(),
            providers: ['google'],
          });
        }
        if (url.startsWith('/api/history?') && method === 'GET') {
          getCount += 1;
          if (getCount === 1) {
            return new Promise<Response>((resolve) => {
              resolveFirstGet = resolve;
            });
          }
          return createJsonResponse({
            entries: [
              makeEntry({ id: 'rerun-entry', label: 'Fresh', ts: 9000 }),
            ],
            total: 1,
            limit: 200,
            offset: 0,
            hasMore: false,
          });
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const { result } = renderHook(() => useSpinHistory(), {
        wrapper: createAuthWrapper(),
      });

      await waitFor(() => {
        expect(getCount).toBe(1);
      });

      let syncNowResolved = false;
      const syncPromise = result.current.syncNow().then(() => {
        syncNowResolved = true;
      });

      // Must NOT resolve prematurely while first GET is still in flight
      await Promise.resolve();
      expect(syncNowResolved).toBe(false);

      await act(async () => {
        resolveFirstGet?.(
          createJsonResponse({
            entries: [],
            total: 0,
            limit: 200,
            offset: 0,
            hasMore: false,
          })
        );
        await syncPromise;
      });

      expect(syncNowResolved).toBe(true);
      expect(getCount).toBe(2);
      expect(result.current.history.map((e) => e.id)).toEqual(['rerun-entry']);
    });

    it('preserves pending queue and anonymous localStorage on 200 text/html (captive portal) and 404 responses without dropping data', async () => {
      localStorage.setItem(
        LOCAL_HISTORY_STORAGE_KEY,
        JSON.stringify([
          makeEntry({ id: 'anon-keep-1', label: 'Anon Keep', ts: 2000 }),
        ])
      );

      let mode: 'html200' | 'notFound404' | 'ok' = 'html200';
      const serverStore = new Map<string, SpinEntry>();

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        const method = (init?.method ?? 'GET').toUpperCase();

        if (url === '/api/auth/me') {
          return createJsonResponse({
            authenticated: true,
            user: makeUser(),
            providers: ['google'],
          });
        }
        if (mode === 'html200') {
          return new Response('<html><body>Captive Portal</body></html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          });
        }
        if (mode === 'notFound404') {
          return createJsonResponse({ error: 'Not Found' }, 404);
        }
        if (url === '/api/history/sync' && method === 'POST') {
          const body = JSON.parse(String(init?.body)) as {
            entries: SpinEntry[];
          };
          for (const e of body.entries) {
            serverStore.set(e.id, e);
          }
          return createJsonResponse({
            entries: body.entries,
            synced: body.entries.length,
            inserted: body.entries.length,
            updated: 0,
          });
        }
        if (url === '/api/history' && method === 'POST') {
          const entry = JSON.parse(String(init?.body)) as SpinEntry;
          serverStore.set(entry.id, entry);
          return createJsonResponse({ entry, created: true }, 201);
        }
        if (url.startsWith('/api/history?') && method === 'GET') {
          const entries = Array.from(serverStore.values());
          return createJsonResponse({
            entries,
            total: entries.length,
            limit: 200,
            offset: 0,
            hasMore: false,
          });
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const { result } = renderHook(() => useSpinHistory(), {
        wrapper: createAuthWrapper(),
      });

      // 200 text/html during migration must NOT wipe anonymous localStorage
      await waitFor(() => {
        expect(result.current.syncStatus).toBe('error');
      });
      expect(localStorage.getItem(LOCAL_HISTORY_STORAGE_KEY)).toContain(
        'anon-keep-1'
      );

      // Add a signed-in spin while server returns 404 on POST /api/history
      mode = 'notFound404';
      act(() => {
        result.current.addEntry({
          label: 'Queued During 404',
          color: '#112233',
          wheelName: 'W',
        });
      });

      await waitFor(() => {
        expect(result.current.syncStatus).toBe('error');
        expect(result.current.pendingCount).toBe(2);
      });
      expect(
        localStorage.getItem(getUserHistoryQueueKey('user-alice'))
      ).toContain('Queued During 404');
      expect(localStorage.getItem(LOCAL_HISTORY_STORAGE_KEY)).toContain(
        'anon-keep-1'
      );

      // Server recovers -> both queued spin and anonymous spin sync intact
      mode = 'ok';
      await act(async () => {
        await result.current.syncNow();
      });

      expect(result.current.syncStatus).toBe('synced');
      expect(result.current.pendingCount).toBe(0);
      expect(serverStore.size).toBe(2);
      expect(localStorage.getItem(LOCAL_HISTORY_STORAGE_KEY)).toBeNull();
    });

    it('preserves all entries when a multi-entry batch hits systemic 415 or systemic all-400 errors', async () => {
      localStorage.setItem(
        LOCAL_HISTORY_STORAGE_KEY,
        JSON.stringify([
          makeEntry({ id: 'sys-1', label: 'Sys 1', ts: 1000 }),
          makeEntry({ id: 'sys-2', label: 'Sys 2', ts: 2000 }),
        ])
      );

      let statusToReturn = 415;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url === '/api/auth/me') {
          return createJsonResponse({
            authenticated: true,
            user: makeUser(),
            providers: ['google'],
          });
        }
        if (url === '/api/history/sync' && method === 'POST') {
          return createJsonResponse(
            { error: `Systemic ${statusToReturn}` },
            statusToReturn
          );
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const { result } = renderHook(() => useSpinHistory(), {
        wrapper: createAuthWrapper(),
      });

      // Systemic 415: must NOT drop anonymous entries
      await waitFor(() => {
        expect(result.current.syncStatus).toBe('error');
      });
      expect(
        JSON.parse(localStorage.getItem(LOCAL_HISTORY_STORAGE_KEY)!)
      ).toHaveLength(2);

      // Systemic 400 on every leaf: must NOT drop anonymous entries
      statusToReturn = 400;
      await act(async () => {
        await result.current.syncNow();
      });

      expect(result.current.syncStatus).toBe('error');
      expect(
        JSON.parse(localStorage.getItem(LOCAL_HISTORY_STORAGE_KEY)!)
      ).toHaveLength(2);
    });

    it('clears anonymous storage when deleting the last local entry and preserves delete/clear during auth loading', async () => {
      // 1. Signed-out delete of last entry removes storage key
      localStorage.setItem(
        LOCAL_HISTORY_STORAGE_KEY,
        JSON.stringify([makeEntry({ id: 'only-1', label: 'Only' })])
      );
      const localHook = renderHook(() => useSpinHistory());
      act(() => {
        localHook.result.current.deleteEntry('only-1');
      });
      expect(localHook.result.current.history).toHaveLength(0);
      expect(localStorage.getItem(LOCAL_HISTORY_STORAGE_KEY)).toBeNull();
      localHook.unmount();

      // 2. Signed-in -> loading (auth.refresh) -> deleteEntry persists to user queue and runs on re-auth
      let resolveRefreshMe: ((res: Response) => void) | null = null;
      let meCalls = 0;
      const deletedIds: string[] = [];

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url === '/api/auth/me') {
          meCalls += 1;
          if (meCalls === 1) {
            return createJsonResponse({
              authenticated: true,
              user: makeUser(),
              providers: ['google'],
            });
          }
          return new Promise<Response>((resolve) => {
            resolveRefreshMe = resolve;
          });
        }
        if (url.startsWith('/api/history?') && method === 'GET') {
          const entries = deletedIds.includes('srv-1')
            ? []
            : [makeEntry({ id: 'srv-1', label: 'Server Item', ts: 5000 })];
          return createJsonResponse({
            entries,
            total: entries.length,
            limit: 200,
            offset: 0,
            hasMore: false,
          });
        }
        if (url === '/api/history/srv-1' && method === 'DELETE') {
          deletedIds.push('srv-1');
          return createJsonResponse({ deleted: true, id: 'srv-1' }, 200);
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const { result } = renderHook(
        () => ({ auth: useAuth(), spinHistory: useSpinHistory() }),
        { wrapper: createAuthWrapper() }
      );

      await waitFor(() => {
        expect(result.current.spinHistory.syncStatus).toBe('synced');
      });

      act(() => {
        void result.current.auth.refresh();
      });
      await waitFor(() => {
        expect(result.current.auth.status).toBe('loading');
      });

      act(() => {
        result.current.spinHistory.deleteEntry('srv-1');
      });

      await act(async () => {
        resolveRefreshMe?.(
          createJsonResponse({
            authenticated: true,
            user: makeUser(),
            providers: ['google'],
          })
        );
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(result.current.spinHistory.syncStatus).toBe('synced');
      });
      expect(deletedIds).toEqual(['srv-1']);
      expect(result.current.spinHistory.history).toHaveLength(0);
    });

    it('recovers from auth.status === unavailable on window focus with cooldown throttle', async () => {
      let backendOnline = false;
      let meCalls = 0;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = getRequestUrl(input);
        if (url === '/api/auth/me') {
          meCalls += 1;
          if (!backendOnline) {
            throw new TypeError('Server restarting');
          }
          return createJsonResponse({
            authenticated: true,
            user: makeUser(),
            providers: ['google'],
          });
        }
        if (url.startsWith('/api/history?')) {
          return createJsonResponse({
            entries: [],
            total: 0,
            limit: 200,
            offset: 0,
            hasMore: false,
          });
        }
        throw new Error(`Unexpected request: ${url}`);
      });

      const { result } = renderHook(
        () => ({ auth: useAuth(), spinHistory: useSpinHistory() }),
        { wrapper: createAuthWrapper() }
      );

      await waitFor(() => {
        expect(result.current.auth.status).toBe('unavailable');
      });
      expect(meCalls).toBe(1);

      // Focus triggers refresh without an `online` event
      backendOnline = true;
      act(() => {
        window.dispatchEvent(new Event('focus'));
      });

      await waitFor(() => {
        expect(result.current.auth.status).toBe('authenticated');
        expect(result.current.spinHistory.syncStatus).toBe('synced');
      });
      expect(meCalls).toBe(2);
    });

    it('sets syncStatus to error (not offline) and stops looping if localStorage write fails during migration', async () => {
      localStorage.setItem(
        LOCAL_HISTORY_STORAGE_KEY,
        JSON.stringify([makeEntry({ id: 'stuck-1', label: 'Stuck', ts: 1000 })])
      );

      let syncCalls = 0;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url === '/api/auth/me') {
          return createJsonResponse({
            authenticated: true,
            user: makeUser(),
            providers: ['google'],
          });
        }
        if (url === '/api/history/sync' && method === 'POST') {
          syncCalls += 1;
          return createJsonResponse({
            entries: [makeEntry({ id: 'stuck-1', label: 'Stuck', ts: 1000 })],
            synced: 1,
            inserted: 1,
            updated: 0,
          });
        }
        if (url.startsWith('/api/history?')) {
          return createJsonResponse({
            entries: [makeEntry({ id: 'stuck-1', label: 'Stuck', ts: 1000 })],
            total: 1,
            limit: 200,
            offset: 0,
            hasMore: false,
          });
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
        throw new Error('Quota / storage blocked');
      });

      const { result } = renderHook(() => useSpinHistory(), {
        wrapper: createAuthWrapper(),
      });

      await waitFor(() => {
        expect(result.current.syncStatus).toBe('error');
      });
      expect(syncCalls).toBe(1);
    });

    it('uses navigator.locks when available to serialize cross-tab flushes', async () => {
      const lockNames: string[] = [];
      const mockLocks = {
        request: vi.fn(
          async <R>(name: string, cb: () => Promise<R> | R): Promise<R> => {
            lockNames.push(name);
            return cb();
          }
        ),
      };
      const originalLocks = (navigator as Navigator & { locks?: unknown })
        .locks;
      Object.defineProperty(window.navigator, 'locks', {
        configurable: true,
        value: mockLocks,
      });

      try {
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
          const url = getRequestUrl(input);
          if (url === '/api/auth/me') {
            return createJsonResponse({
              authenticated: true,
              user: makeUser(),
              providers: ['google'],
            });
          }
          if (url.startsWith('/api/history?')) {
            return createJsonResponse({
              entries: [],
              total: 0,
              limit: 200,
              offset: 0,
              hasMore: false,
            });
          }
          throw new Error(`Unexpected request: ${url}`);
        });

        const { result } = renderHook(() => useSpinHistory(), {
          wrapper: createAuthWrapper(),
        });

        await waitFor(() => {
          expect(result.current.syncStatus).toBe('synced');
        });
        expect(lockNames).toEqual(['vibe-spin:history:sync:user-alice']);
      } finally {
        Object.defineProperty(window.navigator, 'locks', {
          configurable: true,
          value: originalLocks,
        });
      }
    });

    it('still POSTs signed-in addEntry and settles cleanly when localStorage.setItem throws', async () => {
      const posted: SpinEntry[] = [];

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url === '/api/auth/me') {
          return createJsonResponse({
            authenticated: true,
            user: makeUser(),
            providers: ['google'],
          });
        }
        if (url.startsWith('/api/history?') && method === 'GET') {
          return createJsonResponse({
            entries: posted,
            total: posted.length,
            limit: 200,
            offset: 0,
            hasMore: false,
          });
        }
        if (url === '/api/history' && method === 'POST') {
          const entry = JSON.parse(String(init?.body)) as SpinEntry;
          posted.push(entry);
          return createJsonResponse({ entry, created: true }, 201);
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const { result } = renderHook(() => useSpinHistory(), {
        wrapper: createAuthWrapper(),
      });

      await waitFor(() => {
        expect(result.current.syncStatus).toBe('synced');
      });

      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('QuotaExceededError');
      });

      act(() => {
        result.current.addEntry({
          label: 'Quota Full Spin',
          color: '#ff9900',
          wheelName: 'Lunch',
        });
      });

      await waitFor(() => {
        expect(posted).toHaveLength(1);
        expect(result.current.syncStatus).toBe('synced');
      });
      expect(posted[0]!.label).toBe('Quota Full Spin');
      expect(result.current.pendingCount).toBe(0);
    });

    it('sends pre-existing queued op once without looping when getItem works but setItem/removeItem throw', async () => {
      const preOp = createUpsertOperation(
        makeEntry({ id: 'pre-queued-1', label: 'Pre Queued', ts: 5000 })
      );
      saveUserPendingQueue('user-alice', [preOp]);

      let postCount = 0;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url === '/api/auth/me') {
          return createJsonResponse({
            authenticated: true,
            user: makeUser(),
            providers: ['google'],
          });
        }
        if (url === '/api/history' && method === 'POST') {
          postCount += 1;
          const entry = JSON.parse(String(init?.body)) as SpinEntry;
          return createJsonResponse({ entry, created: true }, 201);
        }
        if (url.startsWith('/api/history?') && method === 'GET') {
          return createJsonResponse({
            entries: [preOp.type === 'upsert' ? preOp.entry : makeEntry()],
            total: 1,
            limit: 200,
            offset: 0,
            hasMore: false,
          });
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('Storage write blocked');
      });
      vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
        throw new Error('Storage remove blocked');
      });

      const { result } = renderHook(() => useSpinHistory(), {
        wrapper: createAuthWrapper(),
      });

      await waitFor(() => {
        expect(result.current.syncStatus).toBe('synced');
      });

      expect(postCount).toBe(1);
      expect(result.current.pendingCount).toBe(0);
    });

    it('keeps delete and clear ops queued when DELETE endpoints return 200 text/html (captive portal)', async () => {
      let captivePortal = false;
      const deletedIds: string[] = [];
      let cleared = false;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url === '/api/auth/me') {
          return createJsonResponse({
            authenticated: true,
            user: makeUser(),
            providers: ['google'],
          });
        }
        if (captivePortal && method === 'DELETE') {
          return new Response('<html><body>Portal</body></html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          });
        }
        if (url.startsWith('/api/history?') && method === 'GET') {
          const entries = cleared
            ? []
            : [
                makeEntry({ id: 'del-target', label: 'Target', ts: 3000 }),
              ].filter((e) => !deletedIds.includes(e.id));
          return createJsonResponse({
            entries,
            total: entries.length,
            limit: 200,
            offset: 0,
            hasMore: false,
          });
        }
        if (url === '/api/history/del-target' && method === 'DELETE') {
          deletedIds.push('del-target');
          return createJsonResponse({ deleted: true, id: 'del-target' }, 200);
        }
        if (url === '/api/history' && method === 'DELETE') {
          cleared = true;
          return createJsonResponse({ deletedCount: 1 }, 200);
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const { result } = renderHook(() => useSpinHistory(), {
        wrapper: createAuthWrapper(),
      });

      await waitFor(() => {
        expect(result.current.syncStatus).toBe('synced');
      });

      // Single delete hits captive portal 200 text/html -> MUST stay queued
      captivePortal = true;
      act(() => {
        result.current.deleteEntry('del-target');
      });
      await waitFor(() => {
        expect(result.current.syncStatus).toBe('error');
      });
      expect(result.current.pendingCount).toBe(1);
      expect(deletedIds).toEqual([]);

      // Clear also hits captive portal 200 text/html -> MUST stay queued
      act(() => {
        result.current.clearHistory();
      });
      await waitFor(() => {
        expect(result.current.syncStatus).toBe('error');
      });
      expect(result.current.pendingCount).toBe(1);
      expect(cleared).toBe(false);

      // Portal clears -> syncNow executes DELETE /api/history cleanly
      captivePortal = false;
      await act(async () => {
        await result.current.syncNow();
      });

      expect(result.current.syncStatus).toBe('synced');
      expect(result.current.pendingCount).toBe(0);
      expect(cleared).toBe(true);
    });
  });
});
