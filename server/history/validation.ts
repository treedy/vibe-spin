export interface SpinHistoryEntry {
  id: string;
  wheelName: string;
  label: string;
  color: string;
  ts: number;
}

export interface ListHistoryQuery {
  limit: number;
  offset: number;
}

export const DEFAULT_HISTORY_LIMIT = 200;
export const MAX_HISTORY_LIMIT = 500;
export const MAX_HISTORY_OFFSET = 1_000_000;
export const MAX_BATCH_SIZE = 500;
export const MAX_HISTORY_BODY_BYTES = 1024 * 1024;
export const MAX_ID_LENGTH = 128;
export const MAX_WHEEL_NAME_LENGTH = 200;
export const MAX_LABEL_LENGTH = 200;
export const MAX_COLOR_LENGTH = 64;
export const MIN_TIMESTAMP = 0;
export const MAX_TIMESTAMP = 8_640_000_000_000_000;

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const DIGITS_ONLY_PATTERN = /^\d+$/;

export class HistoryValidationError extends Error {
  readonly code: string;

  constructor(message: string, code = 'VALIDATION_ERROR') {
    super(message);
    this.name = 'HistoryValidationError';
    this.code = code;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateNonEmptyString(
  value: unknown,
  fieldName: string,
  maxLength: number,
  options: { rejectControlChars?: boolean; rejectSlash?: boolean } = {}
): string {
  if (typeof value !== 'string') {
    throw new HistoryValidationError(`${fieldName} must be a string`);
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new HistoryValidationError(`${fieldName} must be a non-empty string`);
  }

  if (trimmed.length > maxLength) {
    throw new HistoryValidationError(
      `${fieldName} must be at most ${maxLength} characters`
    );
  }

  if (trimmed.includes('\0')) {
    throw new HistoryValidationError(
      `${fieldName} must not contain null characters`
    );
  }

  if (options.rejectControlChars && CONTROL_CHAR_PATTERN.test(trimmed)) {
    throw new HistoryValidationError(
      `${fieldName} must not contain control characters`
    );
  }

  if (options.rejectSlash && trimmed.includes('/')) {
    throw new HistoryValidationError(`${fieldName} must not contain "/"`);
  }

  return trimmed;
}

export function validateHistoryEntryId(
  value: unknown,
  fieldName = 'id'
): string {
  return validateNonEmptyString(value, fieldName, MAX_ID_LENGTH, {
    rejectControlChars: true,
    rejectSlash: true,
  });
}

export function validateSpinHistoryEntry(
  value: unknown,
  prefix = ''
): SpinHistoryEntry {
  const labelPrefix = prefix ? `${prefix}.` : '';
  if (!isPlainObject(value)) {
    throw new HistoryValidationError(
      prefix ? `${prefix} must be an object` : 'Request body must be an object'
    );
  }

  const id = validateHistoryEntryId(value.id, `${labelPrefix}id`);
  const wheelName = validateNonEmptyString(
    value.wheelName,
    `${labelPrefix}wheelName`,
    MAX_WHEEL_NAME_LENGTH
  );
  const label = validateNonEmptyString(
    value.label,
    `${labelPrefix}label`,
    MAX_LABEL_LENGTH
  );
  const color = validateNonEmptyString(
    value.color,
    `${labelPrefix}color`,
    MAX_COLOR_LENGTH
  );

  const ts = value.ts;
  if (
    typeof ts !== 'number' ||
    !Number.isFinite(ts) ||
    !Number.isSafeInteger(ts)
  ) {
    throw new HistoryValidationError(
      `${labelPrefix}ts must be a finite safe integer`
    );
  }

  if (ts < MIN_TIMESTAMP || ts > MAX_TIMESTAMP) {
    throw new HistoryValidationError(
      `${labelPrefix}ts must be between ${MIN_TIMESTAMP} and ${MAX_TIMESTAMP}`
    );
  }

  return {
    id,
    wheelName,
    label,
    color,
    ts,
  };
}

export function parseBatchEntriesPayload(body: unknown): SpinHistoryEntry[] {
  if (!isPlainObject(body)) {
    throw new HistoryValidationError('Request body must be an object');
  }

  const rawEntries = body.entries;
  if (!Array.isArray(rawEntries)) {
    throw new HistoryValidationError('entries must be an array');
  }

  if (rawEntries.length > MAX_BATCH_SIZE) {
    throw new HistoryValidationError(
      `entries must contain at most ${MAX_BATCH_SIZE} items`
    );
  }

  const validated: SpinHistoryEntry[] = [];
  for (let i = 0; i < rawEntries.length; i += 1) {
    validated.push(validateSpinHistoryEntry(rawEntries[i], `entries[${i}]`));
  }

  return validated;
}

export type ParsedPostHistoryPayload =
  | { kind: 'single'; entry: SpinHistoryEntry }
  | { kind: 'batch'; entries: SpinHistoryEntry[] };

export function parsePostHistoryPayload(
  body: unknown
): ParsedPostHistoryPayload {
  if (!isPlainObject(body)) {
    throw new HistoryValidationError('Request body must be an object');
  }

  if ('entries' in body) {
    return {
      kind: 'batch',
      entries: parseBatchEntriesPayload(body),
    };
  }

  return {
    kind: 'single',
    entry: validateSpinHistoryEntry(body),
  };
}

export function parseListHistoryQuery(params: {
  limit?: string | undefined;
  offset?: string | undefined;
}): ListHistoryQuery {
  let limit = DEFAULT_HISTORY_LIMIT;
  if (params.limit !== undefined) {
    if (!DIGITS_ONLY_PATTERN.test(params.limit)) {
      throw new HistoryValidationError('limit must be a positive integer');
    }
    const parsedLimit = Number(params.limit);
    if (!Number.isSafeInteger(parsedLimit) || parsedLimit < 1) {
      throw new HistoryValidationError('limit must be a positive integer');
    }
    limit = Math.min(parsedLimit, MAX_HISTORY_LIMIT);
  }

  let offset = 0;
  if (params.offset !== undefined) {
    if (!DIGITS_ONLY_PATTERN.test(params.offset)) {
      throw new HistoryValidationError('offset must be a non-negative integer');
    }
    const parsedOffset = Number(params.offset);
    if (
      !Number.isSafeInteger(parsedOffset) ||
      parsedOffset < 0 ||
      parsedOffset > MAX_HISTORY_OFFSET
    ) {
      throw new HistoryValidationError(
        `offset must be an integer between 0 and ${MAX_HISTORY_OFFSET}`
      );
    }
    offset = parsedOffset;
  }

  return { limit, offset };
}

export function deduplicateEntriesById(
  entries: readonly SpinHistoryEntry[]
): SpinHistoryEntry[] {
  const byId = new Map<string, SpinHistoryEntry>();
  for (const entry of entries) {
    byId.set(entry.id, entry);
  }
  return Array.from(byId.values());
}
