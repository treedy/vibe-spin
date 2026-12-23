import { describe, it, expect, beforeEach } from 'vitest';
import {
  HistoryApiError,
  LOCAL_HISTORY_STORAGE_KEY,
  MAX_COLOR_LENGTH,
  MAX_LABEL_LENGTH,
  MAX_WHEEL_NAME_LENGTH,
  chunkEntriesForBatchSync,
  compareEntriesDesc,
  createClearOperation,
  createDeleteOperation,
  createUpsertOperation,
  enqueueHistoryOperation,
  getUtf8ByteLength,
  loadAllLocalHistoryForMigration,
  loadLocalHistory,
  loadUserPendingQueue,
  mutateUserPendingQueue,
  reconcileHistoryEntries,
  removeCompletedOperations,
  removeLocalHistoryEntriesByIds,
  sanitizeNewSpinEntryInput,
  sanitizeSpinEntry,
  sortEntriesDesc,
  type SpinEntry,
} from './historySync';

function makeEntry(overrides: Partial<SpinEntry> = {}): SpinEntry {
  return {
    id: 'entry-1',
    wheelName: 'Lunch Wheel',
    label: 'Ramen',
    color: '#e63946',
    ts: 1_700_000_000_000,
    ...overrides,
  };
}

describe('historySync pure utilities', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  describe('sort order parity (ts DESC, id DESC)', () => {
    it('sorts by timestamp descending and breaks equal-timestamp ties by id descending', () => {
      const entries = [
        makeEntry({ id: 'e-1', ts: 1000 }),
        makeEntry({ id: 'e-a', ts: 2000 }),
        makeEntry({ id: 'e-c', ts: 2000 }),
        makeEntry({ id: 'e-b', ts: 2000 }),
        makeEntry({ id: 'e-9', ts: 3000 }),
      ];

      const sorted = sortEntriesDesc(entries);
      expect(sorted.map((e) => e.id)).toEqual([
        'e-9',
        'e-c',
        'e-b',
        'e-a',
        'e-1',
      ]);
      expect(
        compareEntriesDesc(
          makeEntry({ id: 'a', ts: 100 }),
          makeEntry({ id: 'a', ts: 100 })
        )
      ).toBe(0);
    });
  });

  describe('queue compaction', () => {
    it('compacts spin A -> clear -> spin B to [clear, upsert B]', () => {
      const a = makeEntry({ id: 'a', label: 'A', ts: 1000 });
      const b = makeEntry({ id: 'b', label: 'B', ts: 2000 });

      let queue = enqueueHistoryOperation([], createUpsertOperation(a));
      queue = enqueueHistoryOperation(queue, createClearOperation());
      queue = enqueueHistoryOperation(queue, createUpsertOperation(b));

      expect(queue.map((op) => op.type)).toEqual(['clear', 'upsert']);
      expect(queue[1]?.type === 'upsert' ? queue[1].entry.id : null).toBe('b');
    });

    it('drops post-clear upsert on delete without appending redundant delete', () => {
      const b = makeEntry({ id: 'b', label: 'B', ts: 2000 });

      let queue = enqueueHistoryOperation([], createClearOperation());
      queue = enqueueHistoryOperation(queue, createUpsertOperation(b));
      queue = enqueueHistoryOperation(queue, createDeleteOperation('b'));

      expect(queue.map((op) => op.type)).toEqual(['clear']);
    });

    it('replaces upsert with delete when no leading clear exists, and replaces delete with upsert', () => {
      const a = makeEntry({ id: 'a', label: 'A', ts: 1000 });

      let queue = enqueueHistoryOperation([], createUpsertOperation(a));
      queue = enqueueHistoryOperation(queue, createDeleteOperation('a'));
      expect(queue.map((op) => op.type)).toEqual(['delete']);

      queue = enqueueHistoryOperation(queue, createUpsertOperation(a));
      expect(queue.map((op) => op.type)).toEqual(['upsert']);
    });

    it('removes only completed opIds while leaving concurrent ops intact', () => {
      const op1 = createUpsertOperation(makeEntry({ id: '1' }));
      const op2 = createUpsertOperation(makeEntry({ id: '2' }));
      const remaining = removeCompletedOperations(
        [op1, op2],
        new Set([op1.opId])
      );
      expect(remaining).toEqual([op2]);
    });
  });

  describe('byte-size and count chunking', () => {
    it('chunks by max item count', () => {
      const entries = Array.from({ length: 5 }, (_, i) =>
        makeEntry({ id: `e-${i}`, ts: 1000 + i })
      );
      const chunks = chunkEntriesForBatchSync(entries, 2, 100_000);
      expect(chunks.map((c) => c.length)).toEqual([2, 2, 1]);
    });

    it('chunks by UTF-8 serialized byte size including multi-byte characters', () => {
      const emojiLabel = '🎉'.repeat(30); // 120 UTF-8 bytes per entry
      const entries = Array.from({ length: 6 }, (_, i) =>
        makeEntry({ id: `utf8-${i}`, label: emojiLabel, ts: 1000 + i })
      );
      const singleSize = getUtf8ByteLength(
        JSON.stringify({ entries: [entries[0]] })
      );
      const twoSize = getUtf8ByteLength(
        JSON.stringify({ entries: [entries[0], entries[1]] })
      );

      // Allow 2 entries per chunk by byte limit, but not 3
      const chunks = chunkEntriesForBatchSync(entries, 500, twoSize + 2);
      expect(chunks.length).toBe(3);
      for (const chunk of chunks) {
        expect(chunk.length).toBe(2);
        expect(
          getUtf8ByteLength(JSON.stringify({ entries: chunk }))
        ).toBeLessThanOrEqual(twoSize + 2);
      }

      // Even if maxBytes is smaller than a single entry, makes forward progress with size 1
      const tinyChunks = chunkEntriesForBatchSync(
        entries.slice(0, 2),
        500,
        singleSize - 50
      );
      expect(tinyChunks.map((c) => c.length)).toEqual([1, 1]);
    });
  });

  describe('reconcileHistoryEntries ordering', () => {
    it('applies user pending queue BEFORE layering unmigrated anonymous spins so older clear does not wipe newer local spins', () => {
      const cachedOld = makeEntry({ id: 'old-1', label: 'Old', ts: 1000 });
      const newerAnon = makeEntry({
        id: 'anon-1',
        label: 'Anon Spin',
        ts: 3000,
      });
      const queuedClear = createClearOperation();

      const merged = reconcileHistoryEntries(
        [cachedOld],
        [queuedClear],
        [newerAnon]
      );

      expect(merged.map((e) => e.id)).toEqual(['anon-1']);
    });

    it('deduplicates colliding IDs and sorts by ts DESC, id DESC', () => {
      const base = [
        makeEntry({ id: 'shared', label: 'Server Copy', ts: 2000 }),
        makeEntry({ id: 'b', label: 'B', ts: 2000 }),
      ];
      const anon = [
        makeEntry({ id: 'shared', label: 'Local Copy', ts: 2000 }),
        makeEntry({ id: 'c', label: 'C', ts: 2000 }),
      ];

      const merged = reconcileHistoryEntries(base, [], anon);
      expect(merged.map((e) => e.id)).toEqual(['shared', 'c', 'b']);
      expect(merged[0]!.label).toBe('Server Copy');
    });
  });

  describe('sanitization vs lenient localStorage loading', () => {
    it('sanitizes blank, whitespace, and oversized input fields cleanly', () => {
      const sanitizedBlank = sanitizeNewSpinEntryInput({
        label: '   ',
        wheelName: '',
        color: '  ',
      });
      expect(sanitizedBlank).toEqual({
        label: 'Untitled',
        wheelName: 'Untitled Wheel',
        color: '#257bf4',
      });

      const sanitizedLong = sanitizeNewSpinEntryInput({
        label: 'A'.repeat(MAX_LABEL_LENGTH + 50),
        wheelName: 'W'.repeat(MAX_WHEEL_NAME_LENGTH + 40),
        color: '#'.repeat(MAX_COLOR_LENGTH + 20),
      });
      expect(sanitizedLong.label).toHaveLength(MAX_LABEL_LENGTH);
      expect(sanitizedLong.wheelName).toHaveLength(MAX_WHEEL_NAME_LENGTH);
      expect(sanitizedLong.color).toHaveLength(MAX_COLOR_LENGTH);
    });

    it('preserves legacy entries with empty or >200-char labels in loadLocalHistory, and sanitizes them during migration', () => {
      const legacyEntries = [
        {
          id: 'legacy-blank',
          wheelName: 'My Wheel',
          label: '   ',
          color: '#ff0000',
          ts: 1000,
        },
        {
          id: 'legacy-long',
          wheelName: 'My Wheel',
          label: 'X'.repeat(250),
          color: '#00ff00',
          ts: 2000,
        },
        {
          id: 'legacy/slash',
          wheelName: '   ',
          label: 'Valid',
          color: '#0000ff',
          ts: 3000.9,
        },
      ];
      localStorage.setItem(
        LOCAL_HISTORY_STORAGE_KEY,
        JSON.stringify(legacyEntries)
      );

      // Signed-out local load keeps all 3 without dropping
      const localLoaded = loadLocalHistory();
      expect(localLoaded).toHaveLength(3);
      expect(localLoaded[0]!.id).toBe('legacy-blank');
      expect(localLoaded[1]!.label).toHaveLength(250);

      // Migration load sanitizes all 3 for server acceptance
      const migrationItems = loadAllLocalHistoryForMigration();
      expect(migrationItems).toHaveLength(3);
      expect(migrationItems[0]!.entry.label).toBe('Untitled');
      expect(migrationItems[1]!.entry.label).toHaveLength(MAX_LABEL_LENGTH);
      expect(migrationItems[2]!.entry.id).toBe('legacy-slash');
      expect(migrationItems[2]!.entry.wheelName).toBe('Untitled Wheel');
      expect(migrationItems[2]!.entry.ts).toBe(3000);
      expect(migrationItems[2]!.originalIds).toEqual(['legacy/slash']);

      // Removing by original/sanitized IDs cleanly wipes localStorage
      const allIds = new Set(
        migrationItems.flatMap((m) => [m.entry.id, ...m.originalIds])
      );
      expect(removeLocalHistoryEntriesByIds(allIds)).toBe(true);
      expect(localStorage.getItem(LOCAL_HISTORY_STORAGE_KEY)).toBeNull();
    });

    it('sanitizeSpinEntry replaces invalid IDs and clamps timestamps', () => {
      const cleaned = sanitizeSpinEntry({
        id: '   ',
        wheelName: 'W',
        label: 'L',
        color: '#fff',
        ts: -50,
      });
      expect(cleaned.id.length).toBeGreaterThan(0);
      expect(cleaned.ts).toBe(0);
    });
  });

  describe('multi-tab safe queue mutation', () => {
    it('re-reads latest persisted queue before applying mutations so concurrent tabs do not clobber each other', () => {
      const opFromTabA = createUpsertOperation(makeEntry({ id: 'tab-a' }));
      const opFromTabB = createUpsertOperation(makeEntry({ id: 'tab-b' }));

      const afterTabA = mutateUserPendingQueue('user-1', (q) =>
        enqueueHistoryOperation(q, opFromTabA)
      );
      const afterTabB = mutateUserPendingQueue('user-1', (q) =>
        enqueueHistoryOperation(q, opFromTabB)
      );

      expect(afterTabA.persisted).toBe(true);
      expect(afterTabB.persisted).toBe(true);
      expect(afterTabB.queue.map((op) => op.opId)).toEqual([
        opFromTabA.opId,
        opFromTabB.opId,
      ]);
      expect(loadUserPendingQueue('user-1')).toHaveLength(2);
    });
  });

  describe('HistoryApiError retryability classification', () => {
    it('treats only 400, 413, 415, 422 as non-retryable and all other statuses as retryable', () => {
      for (const status of [400, 413, 415, 422]) {
        const err = new HistoryApiError(`HTTP ${status}`, { status });
        expect(err.isRetryable).toBe(false);
        expect(err.isAuthError).toBe(false);
      }

      for (const status of [null, 200, 401, 403, 404, 408, 429, 500, 503]) {
        const err = new HistoryApiError(`HTTP ${String(status)}`, { status });
        expect(err.isRetryable).toBe(true);
        expect(err.isAuthError).toBe(status === 401);
      }
    });
  });
});
