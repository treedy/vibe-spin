import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { OIDC_PROVIDERS, type OidcProviderId } from '../config.js';

export interface PkcePair {
  codeVerifier: string;
  codeChallenge: string;
}

export interface OAuthTransaction {
  provider: OidcProviderId;
  state: string;
  nonce: string;
  codeVerifier: string | null;
  redirectTo: string;
  expiresAt: number;
}

const TX_COOKIE_VERSION = 'v1';
const GCM_IV_BYTES = 12;
const GCM_TAG_BYTES = 16;

export function generateRandomToken(byteLength = 32): string {
  return randomBytes(byteLength).toString('base64url');
}

export function generatePkcePair(): PkcePair {
  const codeVerifier = generateRandomToken(32);
  const codeChallenge = createHash('sha256')
    .update(codeVerifier, 'ascii')
    .digest('base64url');
  return { codeVerifier, codeChallenge };
}

export function hashSessionToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

export function deriveEncryptionKey(secret: string | Buffer): Buffer {
  return createHash('sha256').update(secret).digest();
}

export function encryptTransaction(tx: OAuthTransaction, key: Buffer): string {
  const iv = randomBytes(GCM_IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(tx), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [
    TX_COOKIE_VERSION,
    iv.toString('base64url'),
    tag.toString('base64url'),
    ciphertext.toString('base64url'),
  ].join('.');
}

function isValidProviderId(value: unknown): value is OidcProviderId {
  return (
    typeof value === 'string' &&
    (OIDC_PROVIDERS as readonly string[]).includes(value)
  );
}

export function decryptTransaction(
  cookieValue: string,
  key: Buffer,
  nowMs: number = Date.now()
): OAuthTransaction | null {
  const parts = cookieValue.split('.');
  if (parts.length !== 4 || parts[0] !== TX_COOKIE_VERSION) {
    return null;
  }

  const [, ivB64, tagB64, ciphertextB64] = parts;
  if (!ivB64 || !tagB64 || !ciphertextB64) {
    return null;
  }

  try {
    const iv = Buffer.from(ivB64, 'base64url');
    const tag = Buffer.from(tagB64, 'base64url');
    const ciphertext = Buffer.from(ciphertextB64, 'base64url');

    if (iv.length !== GCM_IV_BYTES || tag.length !== GCM_TAG_BYTES) {
      return null;
    }

    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString('utf8');

    const parsed: unknown = JSON.parse(plaintext);
    if (typeof parsed !== 'object' || parsed === null) {
      return null;
    }

    const record = parsed as Record<string, unknown>;
    if (
      !isValidProviderId(record.provider) ||
      typeof record.state !== 'string' ||
      record.state.length === 0 ||
      typeof record.nonce !== 'string' ||
      record.nonce.length === 0 ||
      (record.codeVerifier !== null &&
        typeof record.codeVerifier !== 'string') ||
      typeof record.redirectTo !== 'string' ||
      record.redirectTo.length === 0 ||
      typeof record.expiresAt !== 'number' ||
      !Number.isFinite(record.expiresAt)
    ) {
      return null;
    }

    if (record.expiresAt <= nowMs) {
      return null;
    }

    return {
      provider: record.provider,
      state: record.state,
      nonce: record.nonce,
      codeVerifier: record.codeVerifier,
      redirectTo: record.redirectTo,
      expiresAt: record.expiresAt,
    };
  } catch {
    return null;
  }
}

function hasAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function sanitizeReturnTo(
  raw: string | undefined,
  fallback: string
): string {
  if (!raw || hasAsciiControlChar(raw)) {
    return fallback;
  }
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\')
  ) {
    return fallback;
  }
  return trimmed;
}

export function appendQueryParam(
  targetUrl: string,
  key: string,
  value: string
): string {
  const isRelative = targetUrl.startsWith('/');
  const base = isRelative ? 'http://local.invalid' : undefined;
  const parsed = new URL(targetUrl, base);
  parsed.searchParams.set(key, value);
  if (isRelative) {
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  }
  return parsed.toString();
}
