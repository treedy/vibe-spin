import type { OidcProviderId } from '../config.js';
import type { Queryable } from '../db/pool.js';
import { generateRandomToken, hashSessionToken } from './crypto.js';
import { isOidcProviderId, type VerifiedOidcIdentity } from './providers.js';

export interface AuthenticatedUser {
  id: string;
  displayName: string | null;
  avatarUrl: string | null;
  email: string | null;
  providers: OidcProviderId[];
}

export interface CreatedSession {
  token: string;
  sessionId: string;
  expiresAt: Date;
}

export interface AuthRepository {
  upsertUserFromIdentity(
    identity: VerifiedOidcIdentity
  ): Promise<AuthenticatedUser>;
  createSession(userId: string, ttlSeconds: number): Promise<CreatedSession>;
  findUserBySessionToken(rawToken: string): Promise<AuthenticatedUser | null>;
  deleteSessionByToken(rawToken: string): Promise<void>;
  deleteExpiredSessions(): Promise<number>;
}

interface PoolClientLike extends Queryable {
  release(): void;
}

interface PoolLike extends Queryable {
  connect(): Promise<PoolClientLike>;
}

function isPoolLike(db: Queryable): db is PoolLike {
  return typeof (db as Partial<PoolLike>).connect === 'function';
}

interface UserRow {
  id: string;
  display_name: string | null;
  avatar_url: string | null;
}

interface IdentityLookupRow {
  user_id: string;
}

interface IdentityMetaRow {
  provider: string;
  email: string | null;
}

interface SessionUserRow {
  id: string;
  display_name: string | null;
  avatar_url: string | null;
  email: string | null;
  providers: string[] | null;
}

function normalizeProviders(
  raw: string[] | null | undefined
): OidcProviderId[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const unique = new Set<OidcProviderId>();
  for (const item of raw) {
    if (isOidcProviderId(item)) {
      unique.add(item);
    }
  }
  return Array.from(unique);
}

export class PostgresAuthRepository implements AuthRepository {
  private readonly db: Queryable;
  private readonly now: () => number;

  constructor(db: Queryable, options: { now?: () => number } = {}) {
    this.db = db;
    this.now = options.now ?? (() => Date.now());
  }

  private async withTransaction<T>(
    fn: (client: Queryable) => Promise<T>
  ): Promise<T> {
    if (!isPoolLike(this.db)) {
      return fn(this.db);
    }

    const client = await this.db.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure on broken connections
      }
      throw err;
    } finally {
      client.release();
    }
  }

  private async loadUserMeta(
    client: Queryable,
    userId: string
  ): Promise<{ email: string | null; providers: OidcProviderId[] }> {
    const identitiesRes = await client.query<IdentityMetaRow>(
      `SELECT provider, email
       FROM user_identities
       WHERE user_id = $1
       ORDER BY updated_at DESC`,
      [userId]
    );

    const providers = normalizeProviders(
      identitiesRes.rows.map((row) => row.provider)
    ).sort();

    const emailRow = identitiesRes.rows.find(
      (row) => typeof row.email === 'string' && row.email.trim() !== ''
    );

    return {
      email: emailRow?.email ?? null,
      providers,
    };
  }

  private async updateExistingIdentityUser(
    client: Queryable,
    userId: string,
    identity: VerifiedOidcIdentity
  ): Promise<AuthenticatedUser> {
    await client.query(
      `UPDATE user_identities
       SET email = COALESCE($3, email)
       WHERE provider = $1 AND subject = $2`,
      [identity.provider, identity.subject, identity.email]
    );

    const updatedUserRes = await client.query<UserRow>(
      `UPDATE users
       SET display_name = COALESCE($2, display_name),
           avatar_url = COALESCE($3, avatar_url)
       WHERE id = $1
       RETURNING id, display_name, avatar_url`,
      [userId, identity.displayName, identity.avatarUrl]
    );

    const userRow = updatedUserRes.rows[0];
    if (!userRow) {
      throw new Error(`User ${userId} disappeared during identity update`);
    }

    const meta = await this.loadUserMeta(client, userRow.id);
    return {
      id: userRow.id,
      displayName: userRow.display_name,
      avatarUrl: userRow.avatar_url,
      email: identity.email ?? meta.email,
      providers: meta.providers,
    };
  }

  async upsertUserFromIdentity(
    identity: VerifiedOidcIdentity
  ): Promise<AuthenticatedUser> {
    return this.withTransaction(async (client) => {
      const existing = await client.query<IdentityLookupRow>(
        `SELECT user_id
         FROM user_identities
         WHERE provider = $1 AND subject = $2`,
        [identity.provider, identity.subject]
      );

      const existingRow = existing.rows[0];
      if (existingRow) {
        return this.updateExistingIdentityUser(
          client,
          existingRow.user_id,
          identity
        );
      }

      const insertedUserRes = await client.query<UserRow>(
        `INSERT INTO users (display_name, avatar_url)
         VALUES ($1, $2)
         RETURNING id, display_name, avatar_url`,
        [identity.displayName, identity.avatarUrl]
      );

      const newUser = insertedUserRes.rows[0];
      if (!newUser) {
        throw new Error('Failed to create user record');
      }

      const insertedIdentityRes = await client.query<IdentityLookupRow>(
        `INSERT INTO user_identities (user_id, provider, subject, email)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (provider, subject) DO NOTHING
         RETURNING user_id`,
        [newUser.id, identity.provider, identity.subject, identity.email]
      );

      if (!insertedIdentityRes.rows[0]) {
        // Concurrent first login inserted the identity first; clean up orphan user and reuse existing user
        await client.query('DELETE FROM users WHERE id = $1', [newUser.id]);
        const retry = await client.query<IdentityLookupRow>(
          `SELECT user_id
           FROM user_identities
           WHERE provider = $1 AND subject = $2`,
          [identity.provider, identity.subject]
        );
        const winningRow = retry.rows[0];
        if (!winningRow) {
          throw new Error('Failed to resolve concurrent user identity upsert');
        }
        return this.updateExistingIdentityUser(
          client,
          winningRow.user_id,
          identity
        );
      }

      return {
        id: newUser.id,
        displayName: newUser.display_name,
        avatarUrl: newUser.avatar_url,
        email: identity.email,
        providers: [identity.provider],
      };
    });
  }

  async createSession(
    userId: string,
    ttlSeconds: number
  ): Promise<CreatedSession> {
    const token = generateRandomToken(32);
    const sessionId = hashSessionToken(token);
    const expiresAt = new Date(this.now() + ttlSeconds * 1000);

    await this.db.query(
      `INSERT INTO sessions (id, user_id, expires_at)
       VALUES ($1, $2, $3)`,
      [sessionId, userId, expiresAt.toISOString()]
    );

    return { token, sessionId, expiresAt };
  }

  async findUserBySessionToken(
    rawToken: string
  ): Promise<AuthenticatedUser | null> {
    if (!rawToken) {
      return null;
    }

    const sessionId = hashSessionToken(rawToken);
    const res = await this.db.query<SessionUserRow>(
      `SELECT
         u.id,
         u.display_name,
         u.avatar_url,
         (
           SELECT ui.email
           FROM user_identities ui
           WHERE ui.user_id = u.id AND ui.email IS NOT NULL
           ORDER BY ui.updated_at DESC
           LIMIT 1
         ) AS email,
         COALESCE(
           ARRAY(
             SELECT DISTINCT ui.provider
             FROM user_identities ui
             WHERE ui.user_id = u.id
             ORDER BY ui.provider ASC
           ),
           ARRAY[]::text[]
         ) AS providers
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.id = $1 AND s.expires_at > NOW()`,
      [sessionId]
    );

    const row = res.rows[0];
    if (!row) {
      return null;
    }

    return {
      id: row.id,
      displayName: row.display_name,
      avatarUrl: row.avatar_url,
      email: row.email,
      providers: normalizeProviders(row.providers),
    };
  }

  async deleteSessionByToken(rawToken: string): Promise<void> {
    if (!rawToken) {
      return;
    }
    const sessionId = hashSessionToken(rawToken);
    await this.db.query('DELETE FROM sessions WHERE id = $1', [sessionId]);
  }

  async deleteExpiredSessions(): Promise<number> {
    const res = await this.db.query(
      'DELETE FROM sessions WHERE expires_at <= NOW()'
    );
    return res.rowCount ?? 0;
  }
}
