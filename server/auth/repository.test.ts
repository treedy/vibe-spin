import type { QueryResult } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { hashSessionToken } from './crypto.js';
import { PostgresAuthRepository } from './repository.js';

interface RecordedQuery {
  text: string;
  values: unknown[] | undefined;
}

function createFakePool(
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

  const release = vi.fn();
  const connect = vi.fn(async () => ({ query, release }));

  return { db: { query, connect }, queries, release };
}

describe('PostgresAuthRepository', () => {
  it('creates a new user and identity in a transaction on first login', async () => {
    const { db, queries, release } = createFakePool((text) => {
      if (text.includes('SELECT user_id') && text.includes('user_identities')) {
        return { rows: [] };
      }
      if (text.includes('INSERT INTO users')) {
        return {
          rows: [
            {
              id: 'user-uuid-1',
              display_name: 'Alice',
              avatar_url: 'https://example.com/a.png',
            },
          ],
        };
      }
      if (text.includes('INSERT INTO user_identities')) {
        return { rows: [{ user_id: 'user-uuid-1' }] };
      }
      return { rows: [] };
    });

    const repo = new PostgresAuthRepository(db);
    const user = await repo.upsertUserFromIdentity({
      provider: 'google',
      subject: 'sub-1',
      email: 'alice@example.com',
      displayName: 'Alice',
      avatarUrl: 'https://example.com/a.png',
    });

    expect(user).toEqual({
      id: 'user-uuid-1',
      displayName: 'Alice',
      avatarUrl: 'https://example.com/a.png',
      email: 'alice@example.com',
      providers: ['google'],
    });
    expect(queries[0]?.text).toBe('BEGIN');
    expect(queries[queries.length - 1]?.text).toBe('COMMIT');
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('updates returning user identity while preserving existing displayName when provider omits it', async () => {
    const { db } = createFakePool((text) => {
      if (text.includes('SELECT user_id') && text.includes('user_identities')) {
        return { rows: [{ user_id: 'user-uuid-2' }] };
      }
      if (text.includes('UPDATE users')) {
        return {
          rows: [
            {
              id: 'user-uuid-2',
              display_name: 'Saved Apple Name',
              avatar_url: null,
            },
          ],
        };
      }
      if (text.includes('SELECT provider, email')) {
        return {
          rows: [{ provider: 'apple', email: 'apple@example.com' }],
        };
      }
      return { rows: [] };
    });

    const repo = new PostgresAuthRepository(db);
    const user = await repo.upsertUserFromIdentity({
      provider: 'apple',
      subject: 'apple-sub-1',
      email: null,
      displayName: null,
      avatarUrl: null,
    });

    expect(user).toEqual({
      id: 'user-uuid-2',
      displayName: 'Saved Apple Name',
      avatarUrl: null,
      email: 'apple@example.com',
      providers: ['apple'],
    });
  });

  it('resolves concurrent first-login conflicts without leaving orphan users', async () => {
    let lookupCount = 0;
    const { db, queries } = createFakePool((text) => {
      if (text.includes('SELECT user_id') && text.includes('user_identities')) {
        lookupCount += 1;
        return lookupCount === 1
          ? { rows: [] }
          : { rows: [{ user_id: 'winner-user' }] };
      }
      if (text.includes('INSERT INTO users')) {
        return {
          rows: [{ id: 'orphan-user', display_name: 'Bob', avatar_url: null }],
        };
      }
      if (text.includes('INSERT INTO user_identities')) {
        return { rows: [] };
      }
      if (text.includes('UPDATE users')) {
        return {
          rows: [{ id: 'winner-user', display_name: 'Bob', avatar_url: null }],
        };
      }
      if (text.includes('SELECT provider, email')) {
        return { rows: [{ provider: 'github', email: 'bob@example.com' }] };
      }
      return { rows: [] };
    });

    const repo = new PostgresAuthRepository(db);
    const user = await repo.upsertUserFromIdentity({
      provider: 'github',
      subject: 'gh-123',
      email: 'bob@example.com',
      displayName: 'Bob',
      avatarUrl: null,
    });

    expect(user.id).toBe('winner-user');
    expect(
      queries.some(
        (q) =>
          q.text === 'DELETE FROM users WHERE id = $1' &&
          q.values?.[0] === 'orphan-user'
      )
    ).toBe(true);
  });

  it('stores hashed session tokens, looks up active sessions, and deletes sessions by hash', async () => {
    const fixedNow = 1_700_000_000_000;
    const { db, queries } = createFakePool((text) => {
      if (text.includes('FROM sessions s')) {
        return {
          rows: [
            {
              id: 'user-1',
              display_name: 'Alice',
              avatar_url: 'https://example.com/a.png',
              email: 'alice@example.com',
              providers: ['google', 'github'],
            },
          ],
        };
      }
      return { rows: [], rowCount: 1 };
    });

    const repo = new PostgresAuthRepository(db, { now: () => fixedNow });
    const created = await repo.createSession('user-1', 3600);

    expect(created.sessionId).toBe(hashSessionToken(created.token));
    expect(created.sessionId).not.toBe(created.token);
    expect(created.expiresAt.getTime()).toBe(fixedNow + 3600 * 1000);

    const insertQuery = queries.find((q) =>
      q.text.includes('INSERT INTO sessions')
    );
    expect(insertQuery?.values?.[0]).toBe(created.sessionId);

    const found = await repo.findUserBySessionToken(created.token);
    expect(found).toEqual({
      id: 'user-1',
      displayName: 'Alice',
      avatarUrl: 'https://example.com/a.png',
      email: 'alice@example.com',
      providers: ['google', 'github'],
    });

    await repo.deleteSessionByToken(created.token);
    const deleteQuery = queries.find((q) =>
      q.text.includes('DELETE FROM sessions WHERE id = $1')
    );
    expect(deleteQuery?.values?.[0]).toBe(created.sessionId);

    const deletedCount = await repo.deleteExpiredSessions();
    expect(deletedCount).toBe(1);
    expect(
      queries.some((q) =>
        q.text.includes('DELETE FROM sessions WHERE expires_at <= NOW()')
      )
    ).toBe(true);
  });
});
