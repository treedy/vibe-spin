import { describe, expect, it } from 'vitest';
import {
  DEFAULT_HISTORY_LIMIT,
  HistoryValidationError,
  MAX_BATCH_SIZE,
  MAX_COLOR_LENGTH,
  MAX_HISTORY_LIMIT,
  MAX_HISTORY_OFFSET,
  MAX_ID_LENGTH,
  MAX_LABEL_LENGTH,
  MAX_TIMESTAMP,
  MAX_WHEEL_NAME_LENGTH,
  deduplicateEntriesById,
  parseBatchEntriesPayload,
  parseListHistoryQuery,
  parsePostHistoryPayload,
  validateHistoryEntryId,
  validateSpinHistoryEntry,
  type SpinHistoryEntry,
} from './validation.js';

function makeValidEntry(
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

describe('history validation', () => {
  describe('validateSpinHistoryEntry', () => {
    it('accepts a valid entry and trims string fields', () => {
      const result = validateSpinHistoryEntry({
        id: '  uuid-123  ',
        wheelName: '  Dinner Ideas  ',
        label: '  Tacos  ',
        color: '  #00ffaa  ',
        ts: 1_700_000_000_000,
      });

      expect(result).toEqual({
        id: 'uuid-123',
        wheelName: 'Dinner Ideas',
        label: 'Tacos',
        color: '#00ffaa',
        ts: 1_700_000_000_000,
      });
    });

    it('accepts boundary timestamps 0 and MAX_TIMESTAMP', () => {
      expect(validateSpinHistoryEntry(makeValidEntry({ ts: 0 })).ts).toBe(0);
      expect(
        validateSpinHistoryEntry(makeValidEntry({ ts: MAX_TIMESTAMP })).ts
      ).toBe(MAX_TIMESTAMP);
    });

    it('rejects non-objects', () => {
      for (const bad of [null, undefined, 'str', 123, true, []]) {
        expect(() => validateSpinHistoryEntry(bad)).toThrow(
          HistoryValidationError
        );
      }
    });

    it('rejects missing, non-string, or blank string fields', () => {
      for (const field of ['id', 'wheelName', 'label', 'color'] as const) {
        const missing = { ...makeValidEntry() };
        delete (missing as Record<string, unknown>)[field];
        expect(() => validateSpinHistoryEntry(missing)).toThrow(
          HistoryValidationError
        );

        expect(() =>
          validateSpinHistoryEntry({ ...makeValidEntry(), [field]: 123 })
        ).toThrow(HistoryValidationError);

        expect(() =>
          validateSpinHistoryEntry({ ...makeValidEntry(), [field]: '   ' })
        ).toThrow(HistoryValidationError);
      }
    });

    it('rejects string fields exceeding length limits or containing NUL bytes', () => {
      expect(() =>
        validateSpinHistoryEntry(
          makeValidEntry({ id: 'a'.repeat(MAX_ID_LENGTH + 1) })
        )
      ).toThrow(HistoryValidationError);
      expect(() =>
        validateSpinHistoryEntry(
          makeValidEntry({ wheelName: 'w'.repeat(MAX_WHEEL_NAME_LENGTH + 1) })
        )
      ).toThrow(HistoryValidationError);
      expect(() =>
        validateSpinHistoryEntry(
          makeValidEntry({ label: 'l'.repeat(MAX_LABEL_LENGTH + 1) })
        )
      ).toThrow(HistoryValidationError);
      expect(() =>
        validateSpinHistoryEntry(
          makeValidEntry({ color: 'c'.repeat(MAX_COLOR_LENGTH + 1) })
        )
      ).toThrow(HistoryValidationError);

      expect(() =>
        validateSpinHistoryEntry(makeValidEntry({ label: 'bad\0label' }))
      ).toThrow(HistoryValidationError);
    });

    it('rejects control characters and slashes in id', () => {
      expect(() => validateHistoryEntryId('bad/id')).toThrow(
        HistoryValidationError
      );
      expect(() => validateHistoryEntryId('bad\nid')).toThrow(
        HistoryValidationError
      );
      expect(() => validateHistoryEntryId('bad\x00id')).toThrow(
        HistoryValidationError
      );
    });

    it('rejects invalid ts values', () => {
      for (const badTs of [
        undefined,
        null,
        '1700000000000',
        NaN,
        Infinity,
        -Infinity,
        1.5,
        -1,
        MAX_TIMESTAMP + 1,
        Number.MAX_SAFE_INTEGER + 1,
      ]) {
        expect(() =>
          validateSpinHistoryEntry({ ...makeValidEntry(), ts: badTs })
        ).toThrow(HistoryValidationError);
      }
    });
  });

  describe('parseBatchEntriesPayload & parsePostHistoryPayload', () => {
    it('parses valid batch payloads including empty array', () => {
      expect(parseBatchEntriesPayload({ entries: [] })).toEqual([]);
      expect(parseBatchEntriesPayload({ entries: [makeValidEntry()] })).toEqual(
        [makeValidEntry()]
      );
    });

    it('rejects non-array entries and batches exceeding MAX_BATCH_SIZE', () => {
      expect(() => parseBatchEntriesPayload(null)).toThrow(
        HistoryValidationError
      );
      expect(() => parseBatchEntriesPayload({})).toThrow(
        HistoryValidationError
      );
      expect(() => parseBatchEntriesPayload({ entries: 'nope' })).toThrow(
        HistoryValidationError
      );

      const oversized = Array.from({ length: MAX_BATCH_SIZE + 1 }, (_, i) =>
        makeValidEntry({ id: `e-${i}` })
      );
      expect(() => parseBatchEntriesPayload({ entries: oversized })).toThrow(
        HistoryValidationError
      );
    });

    it('reports indexed validation errors for invalid items in a batch', () => {
      expect(() =>
        parseBatchEntriesPayload({
          entries: [makeValidEntry({ id: 'ok' }), makeValidEntry({ ts: -5 })],
        })
      ).toThrow(/entries\[1\]\.ts/);
    });

    it('distinguishes single vs batch payload in parsePostHistoryPayload', () => {
      const single = parsePostHistoryPayload(makeValidEntry());
      expect(single).toEqual({ kind: 'single', entry: makeValidEntry() });

      const batch = parsePostHistoryPayload({ entries: [makeValidEntry()] });
      expect(batch).toEqual({ kind: 'batch', entries: [makeValidEntry()] });
    });
  });

  describe('parseListHistoryQuery', () => {
    it('uses defaults when omitted', () => {
      expect(parseListHistoryQuery({})).toEqual({
        limit: DEFAULT_HISTORY_LIMIT,
        offset: 0,
      });
    });

    it('parses valid limit/offset and caps limit at MAX_HISTORY_LIMIT', () => {
      expect(parseListHistoryQuery({ limit: '50', offset: '10' })).toEqual({
        limit: 50,
        offset: 10,
      });
      expect(
        parseListHistoryQuery({ limit: String(MAX_HISTORY_LIMIT + 500) })
      ).toEqual({
        limit: MAX_HISTORY_LIMIT,
        offset: 0,
      });
    });

    it('rejects malformed, zero, negative, or out-of-range limit/offset', () => {
      for (const badLimit of ['', '0', '-5', '1.5', '10px', '+10', ' 10 ']) {
        expect(() => parseListHistoryQuery({ limit: badLimit })).toThrow(
          HistoryValidationError
        );
      }
      for (const badOffset of [
        '',
        '-1',
        '1.5',
        'abc',
        String(MAX_HISTORY_OFFSET + 1),
      ]) {
        expect(() => parseListHistoryQuery({ offset: badOffset })).toThrow(
          HistoryValidationError
        );
      }
    });
  });

  describe('deduplicateEntriesById', () => {
    it('keeps the last entry for duplicate ids', () => {
      const deduped = deduplicateEntriesById([
        makeValidEntry({ id: 'a', label: 'First A', ts: 100 }),
        makeValidEntry({ id: 'b', label: 'Only B', ts: 150 }),
        makeValidEntry({ id: 'a', label: 'Latest A', ts: 200 }),
      ]);

      expect(deduped).toEqual([
        makeValidEntry({ id: 'a', label: 'Latest A', ts: 200 }),
        makeValidEntry({ id: 'b', label: 'Only B', ts: 150 }),
      ]);
    });
  });
});
