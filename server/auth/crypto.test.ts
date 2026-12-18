import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  appendQueryParam,
  decryptTransaction,
  deriveEncryptionKey,
  encryptTransaction,
  generatePkcePair,
  hashSessionToken,
  sanitizeReturnTo,
  timingSafeStringEqual,
  type OAuthTransaction,
} from './crypto.js';

describe('auth crypto helpers', () => {
  it('generates RFC 7636 S256 PKCE pairs', () => {
    const { codeVerifier, codeChallenge } = generatePkcePair();
    expect(codeVerifier.length).toBeGreaterThanOrEqual(43);
    const expected = createHash('sha256')
      .update(codeVerifier, 'ascii')
      .digest('base64url');
    expect(codeChallenge).toBe(expected);
  });

  it('hashes session tokens deterministically as 64-char hex', () => {
    const h1 = hashSessionToken('raw-secret-token');
    const h2 = hashSessionToken('raw-secret-token');
    const h3 = hashSessionToken('different-token');
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
    expect(h1).toMatch(/^[a-f0-9]{64}$/);
  });

  it('performs constant-time string comparison including mismatched lengths', () => {
    expect(timingSafeStringEqual('abc123', 'abc123')).toBe(true);
    expect(timingSafeStringEqual('abc123', 'abc124')).toBe(false);
    expect(timingSafeStringEqual('abc', 'abcd')).toBe(false);
  });

  it('encrypts, decrypts, and validates OAuth transactions', () => {
    const key = deriveEncryptionKey('test-secret-key-at-least-32-chars!!');
    const otherKey = deriveEncryptionKey('different-secret-key-at-least-32-ch');
    const tx: OAuthTransaction = {
      provider: 'google',
      state: 'state-123',
      nonce: 'nonce-456',
      codeVerifier: 'verifier-789',
      redirectTo: '/wheels',
      expiresAt: 10_000,
    };

    const encrypted = encryptTransaction(tx, key);
    expect(encrypted).not.toContain('state-123');
    expect(encrypted).not.toContain('verifier-789');

    expect(decryptTransaction(encrypted, key, 5_000)).toEqual(tx);
    expect(decryptTransaction(encrypted, key, 10_000)).toBeNull();
    expect(decryptTransaction(encrypted, otherKey, 5_000)).toBeNull();
    expect(decryptTransaction(`${encrypted}tamper`, key, 5_000)).toBeNull();
    expect(decryptTransaction('malformed', key, 5_000)).toBeNull();
  });

  it('sanitizes returnTo paths against open redirects', () => {
    expect(sanitizeReturnTo('/wheels?tab=recent', '/')).toBe(
      '/wheels?tab=recent'
    );
    expect(sanitizeReturnTo('//evil.example.com', '/')).toBe('/');
    expect(sanitizeReturnTo('https://evil.example.com', '/')).toBe('/');
    expect(sanitizeReturnTo('/\\evil.example.com', '/')).toBe('/');
    expect(sanitizeReturnTo('/ok\r\nSet-Cookie: bad=1', '/')).toBe('/');
    expect(sanitizeReturnTo('/\t/evil.example.com', '/')).toBe('/');
    expect(sanitizeReturnTo('\t/wheels', '/')).toBe('/');
    expect(sanitizeReturnTo('/\x00/evil.example.com', '/')).toBe('/');
    expect(sanitizeReturnTo('/\x0b/evil.example.com', '/')).toBe('/');
    expect(sanitizeReturnTo('/\x1f/evil.example.com', '/')).toBe('/');
    expect(sanitizeReturnTo('/\x7f/evil.example.com', '/')).toBe('/');
    expect(
      sanitizeReturnTo(decodeURIComponent('/%09/evil.example.com'), '/')
    ).toBe('/');
    expect(
      sanitizeReturnTo(decodeURIComponent('/%0a/evil.example.com'), '/')
    ).toBe('/');
    expect(
      sanitizeReturnTo(decodeURIComponent('/%0d/evil.example.com'), '/')
    ).toBe('/');
    expect(
      sanitizeReturnTo(decodeURIComponent('/%00/evil.example.com'), '/')
    ).toBe('/');
    expect(
      sanitizeReturnTo(decodeURIComponent('/%1f/evil.example.com'), '/')
    ).toBe('/');
    expect(
      sanitizeReturnTo(decodeURIComponent('/%7f/evil.example.com'), '/')
    ).toBe('/');
    expect(
      sanitizeReturnTo(decodeURIComponent('/%5cevil.example.com'), '/')
    ).toBe('/');
    expect(sanitizeReturnTo(undefined, '/home')).toBe('/home');
  });

  it('appends query parameters cleanly to relative and absolute URLs', () => {
    expect(appendQueryParam('/', 'auth_error', 'access_denied')).toBe(
      '/?auth_error=access_denied'
    );
    expect(appendQueryParam('/wheels?tab=1#top', 'auth_error', 'failed')).toBe(
      '/wheels?tab=1&auth_error=failed#top'
    );
    expect(
      appendQueryParam('https://spin.example.com/app', 'auth_error', 'denied')
    ).toBe('https://spin.example.com/app?auth_error=denied');
  });
});
