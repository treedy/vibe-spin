import { generateKeyPairSync } from 'node:crypto';
import { SignJWT, importPKCS8, importSPKI, jwtVerify } from 'jose';
import { describe, expect, it, vi } from 'vitest';
import { createDefaultAuthConfig, type AuthConfig } from '../config.js';
import {
  OidcProviderError,
  OidcProviderRegistry,
  createAppleClientSecret,
  parseAppleUserPayload,
  type FetchLike,
} from './providers.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createAllProvidersConfig(applePrivateKey: string): AuthConfig {
  return {
    ...createDefaultAuthConfig({ nodeEnv: 'test', port: 3001 }),
    publicUrl: 'https://spin.example.com',
    providers: {
      google: { clientId: 'google-cid', clientSecret: 'google-secret' },
      github: { clientId: 'github-cid', clientSecret: 'github-secret' },
      apple: {
        clientId: 'com.example.vibespin',
        teamId: 'TEAM123456',
        keyId: 'KEY9876543',
        privateKey: applePrivateKey,
      },
      meta: { clientId: 'meta-cid', clientSecret: 'meta-secret' },
    },
  };
}

describe('OidcProviderRegistry', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  });
  const privatePem = privateKey
    .export({ type: 'pkcs8', format: 'pem' })
    .toString();
  const publicPem = publicKey
    .export({ type: 'spki', format: 'pem' })
    .toString();

  it('mints valid ES256 Apple client_secret JWTs', async () => {
    const jwt = await createAppleClientSecret({
      clientId: 'com.example.vibespin',
      teamId: 'TEAM123456',
      keyId: 'KEY9876543',
      privateKey: privatePem,
    });

    const key = await importSPKI(publicPem, 'ES256');
    const { payload, protectedHeader } = await jwtVerify(jwt, key, {
      issuer: 'TEAM123456',
      audience: 'https://appleid.apple.com',
      subject: 'com.example.vibespin',
    });

    expect(protectedHeader.alg).toBe('ES256');
    expect(protectedHeader.kid).toBe('KEY9876543');
    expect(payload.sub).toBe('com.example.vibespin');
  });

  it('parses Apple first-login user JSON safely', () => {
    expect(
      parseAppleUserPayload(
        JSON.stringify({
          name: { firstName: 'Ada', lastName: 'Lovelace' },
          email: 'ada@example.com',
        })
      )
    ).toEqual({ displayName: 'Ada Lovelace', email: 'ada@example.com' });

    expect(parseAppleUserPayload('{broken json')).toEqual({
      displayName: null,
      email: null,
    });
  });

  it('handles Google OIDC discovery, auth URL, PKCE, and ID token verification', async () => {
    const fetchMock = vi.fn<FetchLike>(async (input, init) => {
      const url = String(input);
      if (
        url === 'https://accounts.google.com/.well-known/openid-configuration'
      ) {
        return jsonResponse({
          issuer: 'https://accounts.google.com',
          authorization_endpoint:
            'https://accounts.google.com/o/oauth2/v2/auth',
          token_endpoint: 'https://oauth2.googleapis.com/token',
          jwks_uri: 'https://www.googleapis.com/oauth2/v3/certs',
        });
      }
      if (url === 'https://oauth2.googleapis.com/token') {
        const body = new URLSearchParams(String(init?.body));
        expect(body.get('code')).toBe('google-code');
        expect(body.get('code_verifier')).toBe('verifier-1');
        expect(body.get('redirect_uri')).toBe(
          'https://spin.example.com/api/auth/callback/google'
        );
        return jsonResponse({ id_token: 'google.id.token' });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const verifyIdToken = vi.fn(async ({ idToken, issuer, audience }) => {
      expect(idToken).toBe('google.id.token');
      expect(issuer).toEqual([
        'https://accounts.google.com',
        'accounts.google.com',
      ]);
      expect(audience).toBe('google-cid');
      return {
        sub: 'google-sub-42',
        email: 'user@gmail.com',
        name: 'Google User',
        picture: 'https://lh3.googleusercontent.com/avatar.png',
        nonce: 'nonce-1',
      };
    });

    const registry = new OidcProviderRegistry(
      createAllProvidersConfig(privatePem),
      { fetchFn: fetchMock, verifyIdToken }
    );

    const authUrl = new URL(
      await registry.createAuthorizationUrl('google', {
        state: 'state-1',
        nonce: 'nonce-1',
        codeChallenge: 'challenge-1',
      })
    );
    expect(authUrl.origin + authUrl.pathname).toBe(
      'https://accounts.google.com/o/oauth2/v2/auth'
    );
    expect(authUrl.searchParams.get('code_challenge')).toBe('challenge-1');
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authUrl.searchParams.get('nonce')).toBe('nonce-1');

    const identity = await registry.exchangeCode('google', {
      code: 'google-code',
      codeVerifier: 'verifier-1',
      expectedNonce: 'nonce-1',
    });

    expect(identity).toEqual({
      provider: 'google',
      subject: 'google-sub-42',
      email: 'user@gmail.com',
      displayName: 'Google User',
      avatarUrl: 'https://lh3.googleusercontent.com/avatar.png',
    });

    // Discovery response should have been cached across calls
    const discoveryCalls = fetchMock.mock.calls.filter(
      ([u]) =>
        String(u) ===
        'https://accounts.google.com/.well-known/openid-configuration'
    );
    expect(discoveryCalls).toHaveLength(1);

    // Nonce mismatch must be rejected
    await expect(
      registry.exchangeCode('google', {
        code: 'google-code',
        codeVerifier: 'verifier-1',
        expectedNonce: 'wrong-nonce',
      })
    ).rejects.toMatchObject({
      code: 'INVALID_ID_TOKEN_NONCE',
      statusCode: 401,
    });
  });

  it('accepts both https://accounts.google.com and accounts.google.com issuers for Google ID tokens', async () => {
    const signingKey = await importPKCS8(privatePem, 'ES256');
    const verifyingKey = await importSPKI(publicPem, 'ES256');

    const signGoogleToken = async (iss: string) =>
      new SignJWT({
        sub: 'google-sub-iss',
        email: 'iss@gmail.com',
        name: 'Issuer Test',
        nonce: 'iss-nonce',
      })
        .setProtectedHeader({ alg: 'ES256' })
        .setIssuer(iss)
        .setAudience('google-cid')
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(signingKey);

    let nextIdToken = '';
    const fetchMock = vi.fn<FetchLike>(async (input) => {
      const url = String(input);
      if (
        url === 'https://accounts.google.com/.well-known/openid-configuration'
      ) {
        return jsonResponse({
          issuer: 'https://accounts.google.com',
          authorization_endpoint:
            'https://accounts.google.com/o/oauth2/v2/auth',
          token_endpoint: 'https://oauth2.googleapis.com/token',
          jwks_uri: 'https://www.googleapis.com/oauth2/v3/certs',
        });
      }
      if (url === 'https://oauth2.googleapis.com/token') {
        return jsonResponse({ id_token: nextIdToken });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const registry = new OidcProviderRegistry(
      createAllProvidersConfig(privatePem),
      {
        fetchFn: fetchMock,
        verifyIdToken: async ({ idToken, issuer, audience }) => {
          const { payload } = await jwtVerify(idToken, verifyingKey, {
            issuer,
            audience,
          });
          return payload;
        },
      }
    );

    nextIdToken = await signGoogleToken('accounts.google.com');
    const withoutScheme = await registry.exchangeCode('google', {
      code: 'c1',
      codeVerifier: 'v1',
      expectedNonce: 'iss-nonce',
    });
    expect(withoutScheme.subject).toBe('google-sub-iss');

    nextIdToken = await signGoogleToken('https://accounts.google.com');
    const withScheme = await registry.exchangeCode('google', {
      code: 'c2',
      codeVerifier: 'v2',
      expectedNonce: 'iss-nonce',
    });
    expect(withScheme.subject).toBe('google-sub-iss');

    nextIdToken = await signGoogleToken('https://evil.example.com');
    await expect(
      registry.exchangeCode('google', {
        code: 'c3',
        codeVerifier: 'v3',
        expectedNonce: 'iss-nonce',
      })
    ).rejects.toMatchObject({
      code: 'INVALID_ID_TOKEN',
      statusCode: 401,
    });
  });

  it('handles GitHub OAuth flow including primary verified email fallback', async () => {
    const fetchMock = vi.fn<FetchLike>(async (input, init) => {
      const url = String(input);
      if (url === 'https://github.com/login/oauth/access_token') {
        const body = new URLSearchParams(String(init?.body));
        expect(body.get('code_verifier')).toBe('gh-verifier');
        return jsonResponse({ access_token: 'gho_token' });
      }
      if (url === 'https://api.github.com/user') {
        return jsonResponse({
          id: 998877,
          login: 'octocat',
          name: null,
          email: null,
          avatar_url: 'https://avatars.githubusercontent.com/u/998877',
        });
      }
      if (url === 'https://api.github.com/user/emails') {
        return jsonResponse([
          { email: 'alt@example.com', primary: false, verified: true },
          { email: 'octo@github.com', primary: true, verified: true },
        ]);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const registry = new OidcProviderRegistry(
      createAllProvidersConfig(privatePem),
      { fetchFn: fetchMock }
    );

    const identity = await registry.exchangeCode('github', {
      code: 'gh-code',
      codeVerifier: 'gh-verifier',
      expectedNonce: 'unused',
    });

    expect(identity).toEqual({
      provider: 'github',
      subject: '998877',
      email: 'octo@github.com',
      displayName: 'octocat',
      avatarUrl: 'https://avatars.githubusercontent.com/u/998877',
    });
  });

  it('handles Apple OIDC form_post without PKCE and signs client_secret JWT', async () => {
    let capturedClientSecret = '';
    const fetchMock = vi.fn<FetchLike>(async (input, init) => {
      const url = String(input);
      if (
        url === 'https://appleid.apple.com/.well-known/openid-configuration'
      ) {
        return jsonResponse({
          issuer: 'https://appleid.apple.com',
          authorization_endpoint: 'https://appleid.apple.com/auth/authorize',
          token_endpoint: 'https://appleid.apple.com/auth/token',
          jwks_uri: 'https://appleid.apple.com/auth/keys',
        });
      }
      if (url === 'https://appleid.apple.com/auth/token') {
        const body = new URLSearchParams(String(init?.body));
        expect(body.get('code_verifier')).toBeNull();
        capturedClientSecret = body.get('client_secret') ?? '';
        return jsonResponse({ id_token: 'apple.id.token' });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const verifyIdToken = vi.fn(async () => ({
      sub: '001234.abcdef.5678',
      email: 'private@privaterelay.appleid.com',
      nonce: 'apple-nonce',
    }));

    const registry = new OidcProviderRegistry(
      createAllProvidersConfig(privatePem),
      { fetchFn: fetchMock, verifyIdToken }
    );

    expect(registry.usesPkce('apple')).toBe(false);
    expect(registry.usesFormPostCallback('apple')).toBe(true);

    const authUrl = new URL(
      await registry.createAuthorizationUrl('apple', {
        state: 'apple-state',
        nonce: 'apple-nonce',
        codeChallenge: null,
      })
    );
    expect(authUrl.searchParams.get('response_mode')).toBe('form_post');
    expect(authUrl.searchParams.get('code_challenge')).toBeNull();

    const identity = await registry.exchangeCode('apple', {
      code: 'apple-code',
      codeVerifier: null,
      expectedNonce: 'apple-nonce',
      appleUserRaw: JSON.stringify({
        name: { firstName: 'Grace', lastName: 'Hopper' },
      }),
    });

    expect(capturedClientSecret.split('.')).toHaveLength(3);
    expect(identity).toEqual({
      provider: 'apple',
      subject: '001234.abcdef.5678',
      email: 'private@privaterelay.appleid.com',
      displayName: 'Grace Hopper',
      avatarUrl: null,
    });
  });

  it('handles Meta OIDC ID token verification and Graph API profile enrichment/fallback', async () => {
    const fetchMock = vi.fn<FetchLike>(async (input) => {
      const url = String(input);
      if (url === 'https://graph.facebook.com/v21.0/oauth/access_token') {
        return jsonResponse({
          id_token: 'meta.id.token',
          access_token: 'meta-access-token',
        });
      }
      if (url === 'https://www.facebook.com/.well-known/openid-configuration') {
        return jsonResponse({
          issuer: 'https://www.facebook.com',
          jwks_uri: 'https://www.facebook.com/.well-known/oauth/openid/jwks/',
        });
      }
      if (url.startsWith('https://graph.facebook.com/v21.0/me')) {
        return jsonResponse({
          id: 'ignored-because-id-token-sub-wins',
          name: 'Meta User',
          email: 'meta@example.com',
          picture: { data: { url: 'https://graph.fb.com/pic.jpg' } },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const verifyIdToken = vi.fn(async () => ({
      sub: 'meta-oidc-sub-1',
      nonce: 'meta-nonce',
      name: 'Meta User',
    }));

    const registry = new OidcProviderRegistry(
      createAllProvidersConfig(privatePem),
      { fetchFn: fetchMock, verifyIdToken }
    );

    const identity = await registry.exchangeCode('meta', {
      code: 'meta-code',
      codeVerifier: 'meta-verifier',
      expectedNonce: 'meta-nonce',
    });

    expect(identity).toEqual({
      provider: 'meta',
      subject: 'meta-oidc-sub-1',
      email: 'meta@example.com',
      displayName: 'Meta User',
      avatarUrl: 'https://graph.fb.com/pic.jpg',
    });
  });

  it('throws OidcProviderError when token exchange fails', async () => {
    const fetchMock = vi.fn<FetchLike>(async (input) => {
      const url = String(input);
      if (url.endsWith('openid-configuration')) {
        return jsonResponse({
          issuer: 'https://accounts.google.com',
          authorization_endpoint:
            'https://accounts.google.com/o/oauth2/v2/auth',
          token_endpoint: 'https://oauth2.googleapis.com/token',
          jwks_uri: 'https://www.googleapis.com/oauth2/v3/certs',
        });
      }
      return jsonResponse({ error: 'invalid_grant' }, 400);
    });

    const registry = new OidcProviderRegistry(
      createAllProvidersConfig(privatePem),
      { fetchFn: fetchMock }
    );

    await expect(
      registry.exchangeCode('google', {
        code: 'bad-code',
        codeVerifier: 'v',
        expectedNonce: 'n',
      })
    ).rejects.toBeInstanceOf(OidcProviderError);
  });
});
