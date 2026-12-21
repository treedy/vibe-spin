import type { QueryResult } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { PostgresHistoryRepository } from './repository.js';

interface RecordedQuery {
  text: string;
  values: unknown[] | undefined;
}

function createFakeDb(
  handler: (
    text: string,
    values?: unknown[]
  ) => { rows: unknown[]; rowCount?: number }
) {
  const queries: RecordedQuery[] = [];
  const query = vi.fn(async (text: string, values?: unknown[]) => {
    queries.push({ text, values });
    const res = handler(text, values);
    return {
      rows: res.rows,
      rowCount: res.rowCount ?? res.rows.length,
    } as unknown as QueryResult;
  });

  return { db: { query }, queries };
}

describe('PostgresHistoryRepository', () => {
  it('lists entries scoped to user_id ordered by ts DESC and converts BIGINT ts strings to numbers', async () => {
    const { db, queries } = createFakeDb((text) => {
      if (text.includes('COUNT(*)')) {
        return { rows: [{ total: '3' }] };
      }
      if (text.includes('SELECT id, wheel_name')) {
        return {
          rows: [
            {
              id: 'entry-2',
              wheel_name: 'Lunch',
              label: 'Sushi',
              color: '#112233',
              ts: '1700000002000',
            },
            {
              id: 'entry-1',
              wheel_name: 'Lunch',
              label: 'Pizza',
              color: '#445566',
              ts: '1700000001000',
            },
          ],
        };
      }
      return { rows: [] };
    });

    const repo = new PostgresHistoryRepository(db);
    const result = await repo.listByUser('user-uuid-1', {
      limit: 2,
      offset: 0,
    });

    expect(result).toEqual({
      entries: [
        {
          id: 'entry-2',
          wheelName: 'Lunch',
          label: 'Sushi',
          color: '#112233',
          ts: 1_700_000_002_000,
        },
        {
          id: 'entry-1',
          wheelName: 'Lunch',
          label: 'Pizza',
          color: '#445566',
          ts: 1_700_000_001_000,
        },
      ],
      total: 3,
    });

    expect(queries).toHaveLength(2);
    expect(queries[0]?.text).toContain('WHERE user_id = $1');
    expect(queries[0]?.values).toEqual(['user-uuid-1']);
    expect(queries[1]?.text).toContain('WHERE user_id = $1');
    expect(queries[1]?.text).toContain('ORDER BY ts DESC, id DESC');
    expect(queries[1]?.values).toEqual(['user-uuid-1', 2, 0]);
  });

  it('skips the page SELECT when total is 0 or offset >= total', async () => {
    const { db, queries } = createFakeDb(() => ({
      rows: [{ total: '2' }],
    }));

    const repo = new PostgresHistoryRepository(db);
    const result = await repo.listByUser('user-uuid-1', {
      limit: 10,
      offset: 5,
    });

    expect(result).toEqual({ entries: [], total: 2 });
    expect(queries).toHaveLength(1);
  });

  it('upserts a single entry scoped to user_id with ON CONFLICT (user_id, id)', async () => {
    const { db, queries } = createFakeDb(() => ({
      rows: [
        {
          id: 'spin-1',
          wheel_name: 'Movies',
          label: 'Dune',
          color: '#ff9900',
          ts: '1700000005000',
          inserted: true,
        },
      ],
    }));

    const repo = new PostgresHistoryRepository(db);
    const result = await repo.upsertEntry('user-uuid-1', {
      id: 'spin-1',
      wheelName: 'Movies',
      label: 'Dune',
      color: '#ff9900',
      ts: 1_700_000_005_000,
    });

    expect(result).toEqual({
      entry: {
        id: 'spin-1',
        wheelName: 'Movies',
        label: 'Dune',
        color: '#ff9900',
        ts: 1_700_000_005_000,
      },
      created: true,
    });
    expect(queries[0]?.text).toContain('ON CONFLICT (user_id, id) DO UPDATE');
    expect(queries[0]?.values).toEqual([
      'user-uuid-1',
      'spin-1',
      'Movies',
      'Dune',
      '#ff9900',
      1_700_000_005_000,
    ]);
  });

  it('batch-upserts via UNNEST, deduplicates duplicate IDs before querying, and counts inserted vs updated', async () => {
    const { db, queries } = createFakeDb(() => ({
      rows: [
        {
          id: 'a',
          wheel_name: 'W',
          label: 'Updated A',
          color: '#111',
          ts: '100',
          inserted: false,
        },
        {
          id: 'b',
          wheel_name: 'W',
          label: 'New B',
          color: '#222',
          ts: '300',
          inserted: true,
        },
      ],
    }));

    const repo = new PostgresHistoryRepository(db);
    const result = await repo.upsertEntries('user-uuid-1', [
      { id: 'a', wheelName: 'W', label: 'Stale A', color: '#000', ts: 50 },
      { id: 'b', wheelName: 'W', label: 'New B', color: '#222', ts: 300 },
      { id: 'a', wheelName: 'W', label: 'Updated A', color: '#111', ts: 100 },
    ]);

    expect(result).toEqual({
      entries: [
        { id: 'b', wheelName: 'W', label: 'New B', color: '#222', ts: 300 },
        { id: 'a', wheelName: 'W', label: 'Updated A', color: '#111', ts: 100 },
      ],
      synced: 2,
      inserted: 1,
      updated: 1,
    });

    expect(queries).toHaveLength(1);
    expect(queries[0]?.text).toContain('FROM UNNEST');
    expect(queries[0]?.text).toContain('ON CONFLICT (user_id, id) DO UPDATE');
    expect(queries[0]?.values).toEqual([
      'user-uuid-1',
      ['a', 'b'],
      ['W', 'W'],
      ['Updated A', 'New B'],
      ['#111', '#222'],
      [100, 300],
    ]);
  });

  it('short-circuits batch upsert on empty input without touching the database', async () => {
    const { db, queries } = createFakeDb(() => ({ rows: [] }));
    const repo = new PostgresHistoryRepository(db);

    const result = await repo.upsertEntries('user-uuid-1', []);
    expect(result).toEqual({ entries: [], synced: 0, inserted: 0, updated: 0 });
    expect(queries).toHaveLength(0);
  });

  it('deletes a single entry scoped to (user_id, id) and returns boolean', async () => {
    const { db, queries } = createFakeDb((_text, values) => ({
      rows: values?.[1] === 'existing-id' ? [{ id: 'existing-id' }] : [],
    }));

    const repo = new PostgresHistoryRepository(db);
    expect(await repo.deleteEntryById('user-uuid-1', 'existing-id')).toBe(true);
    expect(await repo.deleteEntryById('user-uuid-1', 'missing-id')).toBe(false);

    expect(queries[0]?.text).toContain('WHERE user_id = $1 AND id = $2');
    expect(queries[0]?.values).toEqual(['user-uuid-1', 'existing-id']);
  });

  it('clears all entries scoped to user_id and returns deleted row count', async () => {
    const { db, queries } = createFakeDb(() => ({ rows: [], rowCount: 4 }));
    const repo = new PostgresHistoryRepository(db);

    expect(await repo.clearByUser('user-uuid-1')).toBe(4);
    expect(queries[0]?.text).toContain('DELETE FROM spin_history');
    expect(queries[0]?.text).toContain('WHERE user_id = $1');
    expect(queries[0]?.values).toEqual(['user-uuid-1']);
  });
});
