import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  createRequireAuthMiddleware,
  getAuthenticatedUser,
  type AppEnv,
  type AuthService,
} from '../auth/index.js';
import type { NodeEnv } from '../config.js';
import {
  HistoryValidationError,
  MAX_HISTORY_BODY_BYTES,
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
  allowedOrigins?: string[] | undefined;
  maxBodyBytes?: number | undefined;
  nodeEnv?: NodeEnv | undefined;
}

function isJsonContentType(contentType: string | undefined): boolean {
  if (!contentType) {
    return false;
  }
  const mediaType = contentType.split(';')[0]?.trim().toLowerCase();
  return mediaType === 'application/json';
}

function isAllowedMutationOrigin(
  originHeader: string | undefined,
  requestUrl: string,
  publicUrl: string,
  allowedOrigins: string[]
): boolean {
  if (!originHeader) {
    return true;
  }

  for (const candidate of [publicUrl, requestUrl]) {
    try {
      if (originHeader === new URL(candidate).origin) {
        return true;
      }
    } catch {
      // Ignore malformed candidate URL
    }
  }

  return allowedOrigins.includes(originHeader);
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
  allowedOrigins = [],
  maxBodyBytes = MAX_HISTORY_BODY_BYTES,
  nodeEnv,
}: HistoryRouterDependencies): Hono<AppEnv> {
  const history = new Hono<AppEnv>();
  const requireAuth = createRequireAuthMiddleware(authService, { nodeEnv });

  const enforceMutationOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
    const originHeader = c.req.header('origin');
    if (
      !isAllowedMutationOrigin(
        originHeader,
        c.req.url,
        authService.config.publicUrl,
        allowedOrigins
      )
    ) {
      return c.json(
        { error: 'Forbidden origin', code: 'FORBIDDEN_ORIGIN' },
        403
      );
    }
    return next();
  };

  const requireJsonContentType: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (!isJsonContentType(c.req.header('content-type'))) {
      return c.json(
        {
          error: 'Content-Type must be application/json',
          code: 'UNSUPPORTED_MEDIA_TYPE',
        },
        415
      );
    }
    return next();
  };

  const enforceBodyLimit = bodyLimit({
    maxSize: maxBodyBytes,
    onError: (c) =>
      c.json(
        {
          error: `Request body exceeds maximum size of ${maxBodyBytes} bytes`,
          code: 'PAYLOAD_TOO_LARGE',
        },
        413
      ),
  });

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

  history.post(
    '/',
    enforceMutationOrigin,
    requireJsonContentType,
    enforceBodyLimit,
    async (c) => {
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
    }
  );

  history.post(
    '/sync',
    enforceMutationOrigin,
    requireJsonContentType,
    enforceBodyLimit,
    async (c) => {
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
    }
  );

  history.delete('/', enforceMutationOrigin, async (c) => {
    const user = getAuthenticatedUser(c);
    if (!user) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    const deletedCount = await repository.clearByUser(user.id);
    const body: HistoryClearResponse = { deletedCount };
    return c.json(body, 200);
  });

  history.delete('/:id', enforceMutationOrigin, async (c) => {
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
