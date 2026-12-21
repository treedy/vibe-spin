import { Hono, type Context } from 'hono';
import {
  createRequireAuthMiddleware,
  getAuthenticatedUser,
  type AppEnv,
  type AuthService,
} from '../auth/index.js';
import type { NodeEnv } from '../config.js';
import {
  HistoryValidationError,
  parseBatchEntriesPayload,
  parseListHistoryQuery,
  parsePostHistoryPayload,
  validateHistoryEntryId,
  type HistoryRepository,
  type SpinHistoryEntry,
} from '../history/index.js';

export interface HistoryListResponse {
  entries: SpinHistoryEntry[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface HistorySingleUpsertResponse {
  entry: SpinHistoryEntry;
  created: boolean;
}

export interface HistoryBatchSyncResponse {
  entries: SpinHistoryEntry[];
  synced: number;
  inserted: number;
  updated: number;
}

export interface HistoryDeleteEntryResponse {
  deleted: true;
  id: string;
}

export interface HistoryClearResponse {
  deletedCount: number;
}

export interface HistoryRouterDependencies {
  authService: AuthService;
  repository: HistoryRepository;
  nodeEnv?: NodeEnv | undefined;
}

async function readJsonBody(c: Context<AppEnv>): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw new HistoryValidationError(
      'Invalid JSON request body',
      'INVALID_JSON'
    );
  }
}

function handleValidationError(
  c: Context<AppEnv>,
  err: unknown
): Response | null {
  if (err instanceof HistoryValidationError) {
    return c.json({ error: err.message, code: err.code }, 400);
  }
  return null;
}

export function createHistoryRouter({
  authService,
  repository,
  nodeEnv,
}: HistoryRouterDependencies): Hono<AppEnv> {
  const history = new Hono<AppEnv>();
  const requireAuth = createRequireAuthMiddleware(authService, { nodeEnv });

  history.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    return requireAuth(c, next);
  });

  history.get('/', async (c) => {
    const user = getAuthenticatedUser(c);
    if (!user) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    let query;
    try {
      query = parseListHistoryQuery({
        limit: c.req.query('limit'),
        offset: c.req.query('offset'),
      });
    } catch (err) {
      const validationRes = handleValidationError(c, err);
      if (validationRes) {
        return validationRes;
      }
      throw err;
    }

    const result = await repository.listByUser(user.id, query);
    const body: HistoryListResponse = {
      entries: result.entries,
      total: result.total,
      limit: query.limit,
      offset: query.offset,
      hasMore: query.offset + result.entries.length < result.total,
    };

    return c.json(body, 200);
  });

  history.post('/', async (c) => {
    const user = getAuthenticatedUser(c);
    if (!user) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    let parsed;
    try {
      const rawBody = await readJsonBody(c);
      parsed = parsePostHistoryPayload(rawBody);
    } catch (err) {
      const validationRes = handleValidationError(c, err);
      if (validationRes) {
        return validationRes;
      }
      throw err;
    }

    if (parsed.kind === 'batch') {
      const result = await repository.upsertEntries(user.id, parsed.entries);
      const body: HistoryBatchSyncResponse = {
        entries: result.entries,
        synced: result.synced,
        inserted: result.inserted,
        updated: result.updated,
      };
      return c.json(body, 200);
    }

    const result = await repository.upsertEntry(user.id, parsed.entry);
    const body: HistorySingleUpsertResponse = {
      entry: result.entry,
      created: result.created,
    };
    return c.json(body, result.created ? 201 : 200);
  });

  history.post('/sync', async (c) => {
    const user = getAuthenticatedUser(c);
    if (!user) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    let entries: SpinHistoryEntry[];
    try {
      const rawBody = await readJsonBody(c);
      entries = parseBatchEntriesPayload(rawBody);
    } catch (err) {
      const validationRes = handleValidationError(c, err);
      if (validationRes) {
        return validationRes;
      }
      throw err;
    }

    const result = await repository.upsertEntries(user.id, entries);
    const body: HistoryBatchSyncResponse = {
      entries: result.entries,
      synced: result.synced,
      inserted: result.inserted,
      updated: result.updated,
    };
    return c.json(body, 200);
  });

  history.delete('/', async (c) => {
    const user = getAuthenticatedUser(c);
    if (!user) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    const deletedCount = await repository.clearByUser(user.id);
    const body: HistoryClearResponse = { deletedCount };
    return c.json(body, 200);
  });

  history.delete('/:id', async (c) => {
    const user = getAuthenticatedUser(c);
    if (!user) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    let entryId: string;
    try {
      entryId = validateHistoryEntryId(c.req.param('id'));
    } catch (err) {
      const validationRes = handleValidationError(c, err);
      if (validationRes) {
        return validationRes;
      }
      throw err;
    }

    const deleted = await repository.deleteEntryById(user.id, entryId);
    if (!deleted) {
      return c.json(
        { error: 'History entry not found', code: 'NOT_FOUND' },
        404
      );
    }

    const body: HistoryDeleteEntryResponse = {
      deleted: true,
      id: entryId,
    };
    return c.json(body, 200);
  });

  return history;
}
