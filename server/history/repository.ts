import type { Queryable } from '../db/pool.js';
import {
  deduplicateEntriesById,
  type ListHistoryQuery,
  type SpinHistoryEntry,
} from './validation.js';

export interface ListHistoryResult {
  entries: SpinHistoryEntry[];
  total: number;
}

export interface UpsertSingleResult {
  entry: SpinHistoryEntry;
  created: boolean;
}

export interface UpsertBatchResult {
  entries: SpinHistoryEntry[];
  synced: number;
  inserted: number;
  updated: number;
}

export interface HistoryRepository {
  listByUser(
    userId: string,
    query: ListHistoryQuery
  ): Promise<ListHistoryResult>;
  upsertEntry(
    userId: string,
    entry: SpinHistoryEntry
  ): Promise<UpsertSingleResult>;
  upsertEntries(
    userId: string,
    entries: readonly SpinHistoryEntry[]
  ): Promise<UpsertBatchResult>;
  deleteEntryById(userId: string, id: string): Promise<boolean>;
  clearByUser(userId: string): Promise<number>;
}

interface SpinHistoryRow {
  id: string;
  wheel_name: string;
  label: string;
  color: string;
  ts: string | number;
}

interface UpsertHistoryRow extends SpinHistoryRow {
  inserted: boolean;
}

interface CountRow {
  total: string | number;
}

function parseBigIntNumber(value: string | number, fieldName: string): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`Invalid integer value for ${fieldName}: ${String(value)}`);
  }
  return parsed;
}

function mapHistoryRow(row: SpinHistoryRow): SpinHistoryEntry {
  return {
    id: row.id,
    wheelName: row.wheel_name,
    label: row.label,
    color: row.color,
    ts: parseBigIntNumber(row.ts, 'spin_history.ts'),
  };
}

function compareEntriesDesc(a: SpinHistoryEntry, b: SpinHistoryEntry): number {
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
}

export class PostgresHistoryRepository implements HistoryRepository {
  private readonly db: Queryable;

  constructor(db: Queryable) {
    this.db = db;
  }

  async listByUser(
    userId: string,
    query: ListHistoryQuery
  ): Promise<ListHistoryResult> {
    const countRes = await this.db.query<CountRow>(
      `SELECT COUNT(*)::bigint AS total
       FROM spin_history
       WHERE user_id = $1`,
      [userId]
    );

    const totalRow = countRes.rows[0];
    const total = totalRow
      ? parseBigIntNumber(totalRow.total, 'spin_history.total')
      : 0;

    if (total === 0 || query.offset >= total) {
      return { entries: [], total };
    }

    const rowsRes = await this.db.query<SpinHistoryRow>(
      `SELECT id, wheel_name, label, color, ts
       FROM spin_history
       WHERE user_id = $1
       ORDER BY ts DESC, id DESC
       LIMIT $2 OFFSET $3`,
      [userId, query.limit, query.offset]
    );

    const entries = rowsRes.rows.map(mapHistoryRow);
    return {
      entries,
      total: Math.max(total, query.offset + entries.length),
    };
  }

  async upsertEntry(
    userId: string,
    entry: SpinHistoryEntry
  ): Promise<UpsertSingleResult> {
    const res = await this.db.query<UpsertHistoryRow>(
      `INSERT INTO spin_history (user_id, id, wheel_name, label, color, ts)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id, id) DO UPDATE
       SET wheel_name = EXCLUDED.wheel_name,
           label = EXCLUDED.label,
           color = EXCLUDED.color,
           ts = EXCLUDED.ts
       RETURNING id, wheel_name, label, color, ts, (xmax = 0) AS inserted`,
      [userId, entry.id, entry.wheelName, entry.label, entry.color, entry.ts]
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error('Failed to upsert spin history entry');
    }

    return {
      entry: mapHistoryRow(row),
      created: Boolean(row.inserted),
    };
  }

  async upsertEntries(
    userId: string,
    entries: readonly SpinHistoryEntry[]
  ): Promise<UpsertBatchResult> {
    const uniqueEntries = deduplicateEntriesById(entries);
    if (uniqueEntries.length === 0) {
      return {
        entries: [],
        synced: 0,
        inserted: 0,
        updated: 0,
      };
    }

    const ids: string[] = [];
    const wheelNames: string[] = [];
    const labels: string[] = [];
    const colors: string[] = [];
    const timestamps: number[] = [];

    for (const item of uniqueEntries) {
      ids.push(item.id);
      wheelNames.push(item.wheelName);
      labels.push(item.label);
      colors.push(item.color);
      timestamps.push(item.ts);
    }

    const res = await this.db.query<UpsertHistoryRow>(
      `INSERT INTO spin_history (user_id, id, wheel_name, label, color, ts)
       SELECT $1::uuid, u.id, u.wheel_name, u.label, u.color, u.ts
       FROM UNNEST(
         $2::text[],
         $3::text[],
         $4::text[],
         $5::text[],
         $6::bigint[]
       ) AS u(id, wheel_name, label, color, ts)
       ON CONFLICT (user_id, id) DO UPDATE
       SET wheel_name = EXCLUDED.wheel_name,
           label = EXCLUDED.label,
           color = EXCLUDED.color,
           ts = EXCLUDED.ts
       RETURNING id, wheel_name, label, color, ts, (xmax = 0) AS inserted`,
      [userId, ids, wheelNames, labels, colors, timestamps]
    );

    let inserted = 0;
    const saved: SpinHistoryEntry[] = [];
    for (const row of res.rows) {
      if (row.inserted) {
        inserted += 1;
      }
      saved.push(mapHistoryRow(row));
    }

    saved.sort(compareEntriesDesc);

    return {
      entries: saved,
      synced: saved.length,
      inserted,
      updated: saved.length - inserted,
    };
  }

  async deleteEntryById(userId: string, id: string): Promise<boolean> {
    const res = await this.db.query<{ id: string }>(
      `DELETE FROM spin_history
       WHERE user_id = $1 AND id = $2
       RETURNING id`,
      [userId, id]
    );
    return res.rows.length > 0;
  }

  async clearByUser(userId: string): Promise<number> {
    const res = await this.db.query(
      `DELETE FROM spin_history
       WHERE user_id = $1`,
      [userId]
    );
    return res.rowCount ?? 0;
  }
}
