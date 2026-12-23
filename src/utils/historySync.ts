import { generateId } from './id';

export interface SpinEntry {
  id: string;
  wheelName: string;
  label: string;
  color: string;
  ts: number;
}

export interface LocalMigrationItem {
  originalIds: string[];
  entry: SpinEntry;
}

export type PendingHistoryOperation =
  | { opId: string; type: 'upsert'; entry: SpinEntry }
  | { opId: string; type: 'delete'; id: string }
  | { opId: string; type: 'clear' };

interface PersistedPendingQueue {
  version: 1;
  ops: PendingHistoryOperation[];
}

export interface HistoryListResponse {
  entries: SpinEntry[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface HistorySingleUpsertResponse {
  entry: SpinEntry;
  created: boolean;
}

export interface HistoryBatchSyncResponse {
  entries: SpinEntry[];
  synced: number;
  inserted: number;
  updated: number;
}

export const LOCAL_HISTORY_STORAGE_KEY = 'vibe-spin:history';
export const MAX_HISTORY_ENTRIES = 200;
export const HISTORY_SYNC_BATCH_SIZE = 500;
// Comfortably below server's 1 MiB MAX_HISTORY_BODY_BYTES limit
export const MAX_SYNC_BATCH_BYTES = 750_000;

export const MAX_ID_LENGTH = 128;
export const MAX_WHEEL_NAME_LENGTH = 200;
export const MAX_LABEL_LENGTH = 200;
export const MAX_COLOR_LENGTH = 64;

const DEFAULT_FALLBACK_LABEL = 'Untitled';
const DEFAULT_FALLBACK_WHEEL_NAME = 'Untitled Wheel';
const DEFAULT_FALLBACK_COLOR = '#257bf4';

const USER_HISTORY_CACHE_PREFIX = 'vibe-spin:history:user:';
const USER_HISTORY_QUEUE_PREFIX = 'vibe-spin:history:queue:';

const MIN_TIMESTAMP = 0;
const MAX_TIMESTAMP = 8_640_000_000_000_000;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_GLOBAL_PATTERN = /[\u0000-\u001f\u007f]/g;

const utf8Encoder =
  typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

export function getUtf8ByteLength(text: string): number {
  if (utf8Encoder) {
    return utf8Encoder.encode(text).byteLength;
  }
  return text.length * 3;
}

export function getUserHistoryCacheKey(userId: string): string {
  return `${USER_HISTORY_CACHE_PREFIX}${encodeURIComponent(userId)}`;
}

export function getUserHistoryQueueKey(userId: string): string {
  return `${USER_HISTORY_QUEUE_PREFIX}${encodeURIComponent(userId)}`;
}

export function isAbortError(err: unknown): boolean {
  if (err instanceof DOMException) {
    return err.name === 'AbortError';
  }
  return (
    typeof err === 'object' &&
    err !== null &&
    'name' in err &&
    (err as { name?: unknown }).name === 'AbortError'
  );
}

const NON_RETRYABLE_STATUSES = new Set([400, 413, 415, 422]);

export class HistoryApiError extends Error {
  readonly status: number | null;
  readonly isNetworkError: boolean;
  readonly isAuthError: boolean;
  readonly isRetryable: boolean;

  constructor(
    message: string,
    options: {
      status?: number | null;
      isNetworkError?: boolean;
    } = {}
  ) {
    super(message);
    this.name = 'HistoryApiError';
    const status = options.status ?? null;
    const isNetworkError = Boolean(options.isNetworkError);
    this.status = status;
    this.isNetworkError = isNetworkError;
    this.isAuthError = status === 401;
    this.isRetryable =
      isNetworkError || status === null || !NON_RETRYABLE_STATUSES.has(status);
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidEntryId(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= MAX_ID_LENGTH &&
    !trimmed.includes('\0') &&
    !trimmed.includes('/') &&
    !CONTROL_CHAR_PATTERN.test(trimmed)
  );
}

function isValidNonEmptyText(
  value: unknown,
  maxLength: number
): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  return (
    trimmed.length > 0 && trimmed.length <= maxLength && !trimmed.includes('\0')
  );
}

export function isValidSpinEntry(value: unknown): value is SpinEntry {
  if (!isPlainObject(value)) {
    return false;
  }
  if (!isValidEntryId(value.id)) {
    return false;
  }
  if (!isValidNonEmptyText(value.wheelName, MAX_WHEEL_NAME_LENGTH)) {
    return false;
  }
  if (!isValidNonEmptyText(value.label, MAX_LABEL_LENGTH)) {
    return false;
  }
  if (!isValidNonEmptyText(value.color, MAX_COLOR_LENGTH)) {
    return false;
  }
  const ts = value.ts;
  return (
    typeof ts === 'number' &&
    Number.isFinite(ts) &&
    Number.isSafeInteger(ts) &&
    ts >= MIN_TIMESTAMP &&
    ts <= MAX_TIMESTAMP
  );
}

/**
 * Lenient structural check for localStorage reads so legacy or user-created
 * entries with blank/long labels are never silently dropped on reload.
 */
export function isLenientSpinEntry(value: unknown): value is SpinEntry {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    typeof value.wheelName === 'string' &&
    typeof value.label === 'string' &&
    typeof value.color === 'string' &&
    typeof value.ts === 'number' &&
    Number.isFinite(value.ts)
  );
}

function sanitizeTextField(
  value: string,
  maxLength: number,
  fallback: string
): string {
  const cleaned = value.replace(/\0/g, '').trim().slice(0, maxLength).trim();
  return cleaned.length > 0 ? cleaned : fallback;
}

function sanitizeEntryId(id: string): string {
  const cleaned = id
    .replace(CONTROL_CHAR_GLOBAL_PATTERN, '')
    .replace(/\//g, '-')
    .trim()
    .slice(0, MAX_ID_LENGTH)
    .trim();
  return cleaned.length > 0 ? cleaned : generateId();
}

function sanitizeTimestamp(ts: number): number {
  if (!Number.isFinite(ts)) {
    return Date.now();
  }
  const intTs = Math.trunc(ts);
  if (intTs < MIN_TIMESTAMP) {
    return MIN_TIMESTAMP;
  }
  if (intTs > MAX_TIMESTAMP) {
    return MAX_TIMESTAMP;
  }
  return intTs;
}

export function sanitizeNewSpinEntryInput(
  entry: Omit<SpinEntry, 'id' | 'ts'>
): Omit<SpinEntry, 'id' | 'ts'> {
  return {
    wheelName: sanitizeTextField(
      entry.wheelName,
      MAX_WHEEL_NAME_LENGTH,
      DEFAULT_FALLBACK_WHEEL_NAME
    ),
    label: sanitizeTextField(
      entry.label,
      MAX_LABEL_LENGTH,
      DEFAULT_FALLBACK_LABEL
    ),
    color: sanitizeTextField(
      entry.color,
      MAX_COLOR_LENGTH,
      DEFAULT_FALLBACK_COLOR
    ),
  };
}

/**
 * Normalizes any SpinEntry to conform strictly to server validation limits
 * (non-empty trimmed strings, bounded lengths, safe integer timestamp, valid ID).
 */
export function sanitizeSpinEntry(entry: SpinEntry): SpinEntry {
  return {
    id: sanitizeEntryId(entry.id),
    wheelName: sanitizeTextField(
      entry.wheelName,
      MAX_WHEEL_NAME_LENGTH,
      DEFAULT_FALLBACK_WHEEL_NAME
    ),
    label: sanitizeTextField(
      entry.label,
      MAX_LABEL_LENGTH,
      DEFAULT_FALLBACK_LABEL
    ),
    color: sanitizeTextField(
      entry.color,
      MAX_COLOR_LENGTH,
      DEFAULT_FALLBACK_COLOR
    ),
    ts: sanitizeTimestamp(entry.ts),
  };
}

export function normalizeSpinEntry(entry: SpinEntry): SpinEntry {
  return sanitizeSpinEntry(entry);
}

/**
 * Matches server ORDER BY ts DESC, id DESC tie-breaking parity.
 */
export function compareEntriesDesc(a: SpinEntry, b: SpinEntry): number {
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

export function sortEntriesDesc(entries: readonly SpinEntry[]): SpinEntry[] {
  return [...entries].sort(compareEntriesDesc);
}

export function deduplicateEntriesById(
  entries: readonly SpinEntry[]
): SpinEntry[] {
  const seen = new Set<string>();
  const unique: SpinEntry[] = [];
  for (const entry of entries) {
    if (seen.has(entry.id)) {
      continue;
    }
    seen.add(entry.id);
    unique.push(entry);
  }
  return unique;
}

export function sanitizeSpinEntries(raw: unknown): SpinEntry[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const valid: SpinEntry[] = [];
  for (const item of raw) {
    if (isValidSpinEntry(item)) {
      valid.push(sanitizeSpinEntry(item));
    }
  }
  return deduplicateEntriesById(valid);
}

/**
 * Splits entries into chunks satisfying BOTH max item count (default 500)
 * and max serialized JSON payload UTF-8 byte length (default 750 KB, safely
 * under the server's 1 MiB body limit).
 */
export function chunkEntriesForBatchSync(
  entries: readonly SpinEntry[],
  maxItems = HISTORY_SYNC_BATCH_SIZE,
  maxBytes = MAX_SYNC_BATCH_BYTES
): SpinEntry[][] {
  if (entries.length === 0) {
    return [];
  }

  const safeMaxItems = Math.max(1, maxItems);
  const wrapperBytes = getUtf8ByteLength('{"entries":[]}');
  const chunks: SpinEntry[][] = [];
  let currentChunk: SpinEntry[] = [];
  let currentBytes = wrapperBytes;

  for (const entry of entries) {
    const entryBytes = getUtf8ByteLength(JSON.stringify(entry));
    const commaBytes = currentChunk.length > 0 ? 1 : 0;
    const projectedBytes = currentBytes + commaBytes + entryBytes;

    if (
      currentChunk.length > 0 &&
      (currentChunk.length >= safeMaxItems || projectedBytes > maxBytes)
    ) {
      chunks.push(currentChunk);
      currentChunk = [entry];
      currentBytes = wrapperBytes + entryBytes;
    } else {
      currentChunk.push(entry);
      currentBytes = projectedBytes;
    }
  }

  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }

  return chunks;
}

function safeReadStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeWriteStorage(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function safeRemoveStorage(key: string): boolean {
  try {
    localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

function loadRawLocalEntries(): SpinEntry[] {
  const raw = safeReadStorage(LOCAL_HISTORY_STORAGE_KEY);
  if (!raw) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const entries: SpinEntry[] = [];
    for (const item of parsed) {
      if (isLenientSpinEntry(item)) {
        entries.push({
          id: item.id,
          wheelName: item.wheelName,
          label: item.label,
          color: item.color,
          ts: item.ts,
        });
      }
    }
    return entries;
  } catch {
    return [];
  }
}

/**
 * Leniently loads anonymous localStorage history for signed-out usage,
 * preserving legacy/blank/long labels without dropping them on reload.
 */
export function loadLocalHistory(): SpinEntry[] {
  return deduplicateEntriesById(loadRawLocalEntries()).slice(
    0,
    MAX_HISTORY_ENTRIES
  );
}

/**
 * Loads all localStorage entries for sign-in migration, sanitizing each entry
 * for server compatibility while tracking original raw IDs for reliable cleanup.
 */
export function loadAllLocalHistoryForMigration(): LocalMigrationItem[] {
  const rawEntries = loadRawLocalEntries();
  const bySanitizedId = new Map<string, LocalMigrationItem>();

  for (const rawEntry of rawEntries) {
    const sanitized = sanitizeSpinEntry(rawEntry);
    const existing = bySanitizedId.get(sanitized.id);
    if (existing) {
      existing.originalIds.push(rawEntry.id);
    } else {
      bySanitizedId.set(sanitized.id, {
        originalIds: [rawEntry.id],
        entry: sanitized,
      });
    }
  }

  return Array.from(bySanitizedId.values());
}

export function saveLocalHistory(entries: readonly SpinEntry[]): boolean {
  return safeWriteStorage(LOCAL_HISTORY_STORAGE_KEY, JSON.stringify(entries));
}

export function clearLocalHistoryStorage(): boolean {
  return safeRemoveStorage(LOCAL_HISTORY_STORAGE_KEY);
}

export function removeLocalHistoryEntriesByIds(
  idsToRemove: ReadonlySet<string>
): boolean {
  if (idsToRemove.size === 0) {
    return true;
  }
  const remaining = loadRawLocalEntries().filter((entry) => {
    const sanitizedId = sanitizeEntryId(entry.id);
    return !idsToRemove.has(entry.id) && !idsToRemove.has(sanitizedId);
  });
  if (remaining.length === 0) {
    return clearLocalHistoryStorage();
  }
  return saveLocalHistory(remaining);
}

export function loadUserCachedHistory(userId: string): SpinEntry[] {
  const raw = safeReadStorage(getUserHistoryCacheKey(userId));
  if (!raw) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const entries: SpinEntry[] = [];
    for (const item of parsed) {
      if (isLenientSpinEntry(item)) {
        entries.push(sanitizeSpinEntry(item));
      }
    }
    return deduplicateEntriesById(entries).slice(0, MAX_HISTORY_ENTRIES);
  } catch {
    return [];
  }
}

export function saveUserCachedHistory(
  userId: string,
  entries: readonly SpinEntry[]
): boolean {
  return safeWriteStorage(
    getUserHistoryCacheKey(userId),
    JSON.stringify(entries.slice(0, MAX_HISTORY_ENTRIES))
  );
}

export function clearUserCachedHistory(userId: string): boolean {
  return safeRemoveStorage(getUserHistoryCacheKey(userId));
}

function parsePendingOperation(raw: unknown): PendingHistoryOperation | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  const opId =
    typeof raw.opId === 'string' && raw.opId.trim().length > 0
      ? raw.opId.trim()
      : generateId();

  if (raw.type === 'clear') {
    return { opId, type: 'clear' };
  }
  if (raw.type === 'delete' && isValidEntryId(raw.id)) {
    return { opId, type: 'delete', id: raw.id.trim() };
  }
  if (raw.type === 'upsert' && isLenientSpinEntry(raw.entry)) {
    return { opId, type: 'upsert', entry: sanitizeSpinEntry(raw.entry) };
  }
  return null;
}

export function loadUserPendingQueue(
  userId: string
): PendingHistoryOperation[] {
  const raw = safeReadStorage(getUserHistoryQueueKey(userId));
  if (!raw) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    const rawOps = Array.isArray(parsed)
      ? parsed
      : isPlainObject(parsed) && Array.isArray(parsed.ops)
        ? parsed.ops
        : [];
    const ops: PendingHistoryOperation[] = [];
    for (const item of rawOps) {
      const op = parsePendingOperation(item);
      if (op) {
        ops.push(op);
      }
    }
    return ops;
  } catch {
    return [];
  }
}

export function saveUserPendingQueue(
  userId: string,
  ops: readonly PendingHistoryOperation[]
): boolean {
  if (ops.length === 0) {
    return safeRemoveStorage(getUserHistoryQueueKey(userId));
  }
  const payload: PersistedPendingQueue = {
    version: 1,
    ops: [...ops],
  };
  return safeWriteStorage(
    getUserHistoryQueueKey(userId),
    JSON.stringify(payload)
  );
}

export interface MutateQueueResult {
  queue: PendingHistoryOperation[];
  persisted: boolean;
}

/**
 * Re-reads the persisted queue from localStorage before applying a mutation
 * and writing back, preventing concurrent tabs from clobbering each other's
 * queued operations. When `useInMemoryFallback` is true (after a storage write
 * failure), mutates `fallbackQueue` directly so in-memory ops are neither
 * dropped nor resurrected from stale storage.
 */
export function mutateUserPendingQueue(
  userId: string,
  mutator: (current: PendingHistoryOperation[]) => PendingHistoryOperation[],
  options: {
    useInMemoryFallback?: boolean;
    fallbackQueue?: readonly PendingHistoryOperation[];
  } = {}
): MutateQueueResult {
  const base = options.useInMemoryFallback
    ? [...(options.fallbackQueue ?? [])]
    : loadUserPendingQueue(userId);
  const next = mutator(base);
  const persisted = saveUserPendingQueue(userId, next);
  return { queue: next, persisted };
}

export function createUpsertOperation(
  entry: SpinEntry
): PendingHistoryOperation {
  return {
    opId: generateId(),
    type: 'upsert',
    entry: sanitizeSpinEntry(entry),
  };
}

export function createDeleteOperation(id: string): PendingHistoryOperation {
  return {
    opId: generateId(),
    type: 'delete',
    id: sanitizeEntryId(id),
  };
}

export function createClearOperation(): PendingHistoryOperation {
  return {
    opId: generateId(),
    type: 'clear',
  };
}

/**
 * Appends a mutation to the ordered pending queue while compacting superseded
 * operations without ever breaking chronological semantics (e.g. spin A ->
 * clear -> spin B compacts to [clear, upsert B]).
 */
export function enqueueHistoryOperation(
  queue: readonly PendingHistoryOperation[],
  nextOp: PendingHistoryOperation
): PendingHistoryOperation[] {
  if (nextOp.type === 'clear') {
    return [nextOp];
  }

  if (nextOp.type === 'upsert') {
    const filtered = queue.filter((op) => {
      if (op.type === 'upsert' && op.entry.id === nextOp.entry.id) {
        return false;
      }
      if (op.type === 'delete' && op.id === nextOp.entry.id) {
        return false;
      }
      return true;
    });
    return [...filtered, nextOp];
  }

  // nextOp.type === 'delete'
  const filtered = queue.filter((op) => {
    if (op.type === 'upsert' && op.entry.id === nextOp.id) {
      return false;
    }
    if (op.type === 'delete' && op.id === nextOp.id) {
      return false;
    }
    return true;
  });

  // If a pending `clear` is still queued ahead of everything, removing any
  // post-clear upsert is sufficient because the server will be wiped first.
  const startsWithClear = filtered.length > 0 && filtered[0]?.type === 'clear';
  if (startsWithClear) {
    return filtered;
  }

  return [...filtered, nextOp];
}

export function removeCompletedOperations(
  queue: readonly PendingHistoryOperation[],
  completedOpIds: ReadonlySet<string>
): PendingHistoryOperation[] {
  if (completedOpIds.size === 0) {
    return [...queue];
  }
  return queue.filter((op) => !completedOpIds.has(op.opId));
}

/**
 * Deterministically merges base entries (server or cached user history),
 * pending user queue operations (applied FIRST so an older queued `clear`
 * does not wipe newer anonymous spins), and unmigrated local entries (layered
 * ON TOP after the queue), deduplicated by `id` and sorted by `ts DESC, id DESC`.
 */
export function reconcileHistoryEntries(
  baseEntries: readonly SpinEntry[],
  pendingOps: readonly PendingHistoryOperation[],
  unmigratedLocalEntries: readonly SpinEntry[]
): SpinEntry[] {
  let byId = new Map<string, SpinEntry>();

  for (const entry of baseEntries) {
    byId.set(entry.id, entry);
  }

  // Apply user's pending queue operations first in chronological order.
  for (const op of pendingOps) {
    if (op.type === 'clear') {
      byId = new Map<string, SpinEntry>();
    } else if (op.type === 'delete') {
      byId.delete(op.id);
    } else if (op.type === 'upsert') {
      byId.set(op.entry.id, op.entry);
    }
  }

  // Layer unmigrated anonymous local entries on top AFTER pendingOps so
  // spins made while signed out / unavailable survive an older queued clear.
  for (const entry of unmigratedLocalEntries) {
    if (!byId.has(entry.id)) {
      byId.set(entry.id, entry);
    }
  }

  return sortEntriesDesc(Array.from(byId.values())).slice(
    0,
    MAX_HISTORY_ENTRIES
  );
}

export function isBrowserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

async function parseJsonResponse<T>(response: Response): Promise<T> {
  const contentType = response.headers?.get('content-type') ?? '';
  if (contentType && !contentType.toLowerCase().includes('json')) {
    throw new HistoryApiError('Unexpected non-JSON response from history API', {
      status: response.ok ? null : response.status,
    });
  }
  try {
    return (await response.json()) as T;
  } catch {
    throw new HistoryApiError(
      'Failed to parse JSON response from history API',
      {
        status: response.ok ? null : response.status,
      }
    );
  }
}

async function requestHistoryApi(
  url: string,
  init: RequestInit,
  signal?: AbortSignal
): Promise<Response> {
  if (typeof globalThis.fetch !== 'function') {
    throw new HistoryApiError('Fetch API unavailable', {
      isNetworkError: true,
    });
  }

  let response: Response;
  try {
    const requestInit: RequestInit = {
      ...init,
      credentials: 'same-origin',
    };
    if (signal) {
      requestInit.signal = signal;
    }
    response = await globalThis.fetch(url, requestInit);
  } catch (err) {
    if (isAbortError(err)) {
      throw err;
    }
    throw new HistoryApiError(
      'Network error while communicating with history API',
      {
        isNetworkError: true,
      }
    );
  }

  return response;
}

export async function fetchServerHistory(
  options: { limit?: number; offset?: number; signal?: AbortSignal } = {}
): Promise<SpinEntry[]> {
  const limit = options.limit ?? MAX_HISTORY_ENTRIES;
  const offset = options.offset ?? 0;
  const response = await requestHistoryApi(
    `/api/history?limit=${limit}&offset=${offset}`,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json',
      },
    },
    options.signal
  );

  if (!response.ok) {
    throw new HistoryApiError(`Failed to load history (${response.status})`, {
      status: response.status,
    });
  }

  const data = await parseJsonResponse<Partial<HistoryListResponse>>(response);
  if (!isPlainObject(data) || !Array.isArray(data.entries)) {
    throw new HistoryApiError('Invalid history list payload', {
      status: response.status,
    });
  }

  return sortEntriesDesc(sanitizeSpinEntries(data.entries)).slice(
    0,
    MAX_HISTORY_ENTRIES
  );
}

export async function postSingleHistoryEntry(
  entry: SpinEntry,
  signal?: AbortSignal
): Promise<SpinEntry> {
  const normalized = sanitizeSpinEntry(entry);
  const response = await requestHistoryApi(
    '/api/history',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(normalized),
    },
    signal
  );

  if (!response.ok) {
    throw new HistoryApiError(
      `Failed to save history entry (${response.status})`,
      {
        status: response.status,
      }
    );
  }

  const data =
    await parseJsonResponse<Partial<HistorySingleUpsertResponse>>(response);
  if (isPlainObject(data) && isValidSpinEntry(data.entry)) {
    return sanitizeSpinEntry(data.entry);
  }
  return normalized;
}

export async function syncHistoryBatch(
  entries: readonly SpinEntry[],
  signal?: AbortSignal
): Promise<SpinEntry[]> {
  const normalized = deduplicateEntriesById(entries.map(sanitizeSpinEntry));
  if (normalized.length === 0) {
    return [];
  }

  const response = await requestHistoryApi(
    '/api/history/sync',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ entries: normalized }),
    },
    signal
  );

  if (!response.ok) {
    throw new HistoryApiError(
      `Failed to sync history batch (${response.status})`,
      {
        status: response.status,
      }
    );
  }

  const data =
    await parseJsonResponse<Partial<HistoryBatchSyncResponse>>(response);
  if (isPlainObject(data) && Array.isArray(data.entries)) {
    return sortEntriesDesc(sanitizeSpinEntries(data.entries));
  }
  return sortEntriesDesc(normalized);
}

export async function deleteServerHistoryEntry(
  id: string,
  signal?: AbortSignal
): Promise<void> {
  const response = await requestHistoryApi(
    `/api/history/${encodeURIComponent(id)}`,
    {
      method: 'DELETE',
      headers: {
        Accept: 'application/json',
      },
    },
    signal
  );

  // Treat 404 as idempotent success (already deleted on server)
  if (response.status === 404) {
    return;
  }

  if (!response.ok) {
    throw new HistoryApiError(
      `Failed to delete history entry (${response.status})`,
      { status: response.status }
    );
  }

  await parseJsonResponse<unknown>(response);
}

export async function clearServerHistory(signal?: AbortSignal): Promise<void> {
  const response = await requestHistoryApi(
    '/api/history',
    {
      method: 'DELETE',
      headers: {
        Accept: 'application/json',
      },
    },
    signal
  );

  if (!response.ok) {
    throw new HistoryApiError(`Failed to clear history (${response.status})`, {
      status: response.status,
    });
  }

  await parseJsonResponse<unknown>(response);
}
