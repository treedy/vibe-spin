import {
  SignJWT,
  createRemoteJWKSet,
  importPKCS8,
  jwtVerify,
  type JWTPayload,
} from 'jose';
import {
  OIDC_PROVIDERS,
  type AppleOidcProviderConfig,
  type AuthConfig,
  type OidcProviderId,
} from '../config.js';
import { timingSafeStringEqual } from './crypto.js';

export interface VerifiedOidcIdentity {
  provider: OidcProviderId;
  subject: string;
  email: string | null;
  displayName: string | null;
  avatarUrl: string | null;
}

export interface OidcDiscoveryDocument {
  issuer: string;
  authorization_endpoint?: string;
  token_endpoint?: string;
  jwks_uri?: string;
}

export interface VerifyIdTokenParams {
  idToken: string;
  jwksUri: string;
  issuer: string | string[];
  audience: string;
}

export type VerifyIdTokenFn = (
  params: VerifyIdTokenParams
) => Promise<JWTPayload>;

export type FetchLike = (
  input: string | URL,
  init?: RequestInit
) => Promise<Response>;

export interface OidcProviderRegistryOptions {
  fetchFn?: FetchLike | undefined;
  verifyIdToken?: VerifyIdTokenFn | undefined;
  now?: (() => number) | undefined;
  discoveryTtlMs?: number | undefined;
  requestTimeoutMs?: number | undefined;
}

export class OidcProviderError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(
    message: string,
    code: string = 'OIDC_EXCHANGE_FAILED',
    statusCode: number = 502,
    options?: { cause?: unknown }
  ) {
    super(message, options);
    this.name = 'OidcProviderError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

const GOOGLE_DISCOVERY_URL =
  'https://accounts.google.com/.well-known/openid-configuration';
const APPLE_DISCOVERY_URL =
  'https://appleid.apple.com/.well-known/openid-configuration';
const META_DISCOVERY_URL =
  'https://www.facebook.com/.well-known/openid-configuration';

const GOOGLE_FALLBACK_ENDPOINTS = {
  issuer: 'https://accounts.google.com',
  authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenEndpoint: 'https://oauth2.googleapis.com/token',
  jwksUri: 'https://www.googleapis.com/oauth2/v3/certs',
};

const APPLE_FALLBACK_ENDPOINTS = {
  issuer: 'https://appleid.apple.com',
  authorizationEndpoint: 'https://appleid.apple.com/auth/authorize',
  tokenEndpoint: 'https://appleid.apple.com/auth/token',
  jwksUri: 'https://appleid.apple.com/auth/keys',
};

const GITHUB_ENDPOINTS = {
  authorizationEndpoint: 'https://github.com/login/oauth/authorize',
  tokenEndpoint: 'https://github.com/login/oauth/access_token',
  userEndpoint: 'https://api.github.com/user',
  emailsEndpoint: 'https://api.github.com/user/emails',
};

const META_ENDPOINTS = {
  issuer: 'https://www.facebook.com',
  authorizationEndpoint: 'https://www.facebook.com/v21.0/dialog/oauth',
  tokenEndpoint: 'https://graph.facebook.com/v21.0/oauth/access_token',
  jwksUri: 'https://www.facebook.com/.well-known/oauth/openid/jwks/',
  userEndpoint:
    'https://graph.facebook.com/v21.0/me?fields=id,name,email,picture.type(large)',
};

const DEFAULT_DISCOVERY_TTL_MS = 60 * 60 * 1000;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;

export function isOidcProviderId(value: string): value is OidcProviderId {
  return (OIDC_PROVIDERS as readonly string[]).includes(value);
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function extractMetaPictureUrl(picture: unknown): string | null {
  const direct = asNonEmptyString(picture);
  if (direct) {
    return direct;
  }
  if (typeof picture === 'object' && picture !== null) {
    const data = (picture as Record<string, unknown>).data;
    if (typeof data === 'object' && data !== null) {
      return asNonEmptyString((data as Record<string, unknown>).url);
    }
  }
  return null;
}

interface ParsedAppleUser {
  displayName: string | null;
  email: string | null;
}

export function parseAppleUserPayload(
  raw: string | null | undefined
): ParsedAppleUser {
  if (!raw) {
    return { displayName: null, email: null };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) {
      return { displayName: null, email: null };
    }
    const record = parsed as Record<string, unknown>;
    const email = asNonEmptyString(record.email);
    let displayName: string | null = null;
    if (typeof record.name === 'object' && record.name !== null) {
      const nameObj = record.name as Record<string, unknown>;
      const parts = [
        asNonEmptyString(nameObj.firstName),
        asNonEmptyString(nameObj.lastName),
      ].filter((part): part is string => part !== null);
      if (parts.length > 0) {
        displayName = parts.join(' ');
      }
    }
    return { displayName, email };
  } catch {
    return { displayName: null, email: null };
  }
}

export async function createAppleClientSecret(
  config: Extract<AppleOidcProviderConfig, { teamId: string }>
): Promise<string> {
  const privateKey = await importPKCS8(config.privateKey, 'ES256');
  return new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: config.keyId })
    .setIssuer(config.teamId)
    .setSubject(config.clientId)
    .setAudience(APPLE_FALLBACK_ENDPOINTS.issuer)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(privateKey);
}

interface CachedDiscovery {
  doc: OidcDiscoveryDocument;
  expiresAt: number;
}

export class OidcProviderRegistry {
  private readonly config: AuthConfig;
  private readonly fetchFn: FetchLike;
  private readonly verifyIdTokenFn: VerifyIdTokenFn;
  private readonly now: () => number;
  private readonly discoveryTtlMs: number;
  private readonly requestTimeoutMs: number;
  private readonly discoveryCache = new Map<string, CachedDiscovery>();
  private readonly jwksCache = new Map<
    string,
    ReturnType<typeof createRemoteJWKSet>
  >();

  constructor(config: AuthConfig, options: OidcProviderRegistryOptions = {}) {
    this.config = config;
    this.fetchFn = options.fetchFn ?? fetch;
    this.now = options.now ?? (() => Date.now());
    this.discoveryTtlMs = options.discoveryTtlMs ?? DEFAULT_DISCOVERY_TTL_MS;
    this.requestTimeoutMs =
      options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.verifyIdTokenFn =
      options.verifyIdToken ??
      (async ({ idToken, jwksUri, issuer, audience }) => {
        let jwks = this.jwksCache.get(jwksUri);
        if (!jwks) {
          jwks = createRemoteJWKSet(new URL(jwksUri));
          this.jwksCache.set(jwksUri, jwks);
        }
        const { payload } = await jwtVerify(idToken, jwks, {
          issuer,
          audience,
        });
        return payload;
      });
  }

  getEnabledProviders(): OidcProviderId[] {
    return OIDC_PROVIDERS.filter((provider) => this.isEnabled(provider));
  }

  isEnabled(provider: OidcProviderId): boolean {
    return this.config.providers[provider] !== null;
  }

  usesPkce(provider: OidcProviderId): boolean {
    // Sign in with Apple does not support PKCE on /auth/token
    return provider !== 'apple';
  }

  usesFormPostCallback(provider: OidcProviderId): boolean {
    return provider === 'apple';
  }

  getCallbackUrl(provider: OidcProviderId): string {
    return `${this.config.publicUrl}/api/auth/callback/${provider}`;
  }

  private async fetchJson<T>(
    url: string,
    init: RequestInit = {}
  ): Promise<{ ok: boolean; status: number; data: T | null }> {
    const response = await this.fetchFn(url, {
      ...init,
      signal: init.signal ?? AbortSignal.timeout(this.requestTimeoutMs),
    });

    let data: T | null = null;
    try {
      data = (await response.json()) as T;
    } catch {
      data = null;
    }
    return { ok: response.ok, status: response.status, data };
  }

  async getDiscoveryDocument(
    discoveryUrl: string
  ): Promise<OidcDiscoveryDocument> {
    const cached = this.discoveryCache.get(discoveryUrl);
    if (cached && cached.expiresAt > this.now()) {
      return cached.doc;
    }

    const { ok, status, data } =
      await this.fetchJson<OidcDiscoveryDocument>(discoveryUrl);
    if (!ok || !data || typeof data.issuer !== 'string') {
      throw new OidcProviderError(
        `OIDC discovery failed for ${discoveryUrl} (status ${status})`,
        'OIDC_DISCOVERY_FAILED'
      );
    }

    this.discoveryCache.set(discoveryUrl, {
      doc: data,
      expiresAt: this.now() + this.discoveryTtlMs,
    });
    return data;
  }

  async createAuthorizationUrl(
    provider: OidcProviderId,
    params: {
      state: string;
      nonce: string;
      codeChallenge: string | null;
    }
  ): Promise<string> {
    const redirectUri = this.getCallbackUrl(provider);

    switch (provider) {
      case 'google': {
        const cfg = this.config.providers.google;
        if (!cfg) {
          throw new OidcProviderError(
            'Google OIDC is not configured',
            'PROVIDER_NOT_CONFIGURED',
            404
          );
        }
        const discovery = await this.getDiscoveryDocument(GOOGLE_DISCOVERY_URL);
        const endpoint =
          discovery.authorization_endpoint ??
          GOOGLE_FALLBACK_ENDPOINTS.authorizationEndpoint;
        const url = new URL(endpoint);
        url.searchParams.set('client_id', cfg.clientId);
        url.searchParams.set('redirect_uri', redirectUri);
        url.searchParams.set('response_type', 'code');
        url.searchParams.set('scope', 'openid email profile');
        url.searchParams.set('state', params.state);
        url.searchParams.set('nonce', params.nonce);
        if (params.codeChallenge) {
          url.searchParams.set('code_challenge', params.codeChallenge);
          url.searchParams.set('code_challenge_method', 'S256');
        }
        return url.toString();
      }

      case 'github': {
        const cfg = this.config.providers.github;
        if (!cfg) {
          throw new OidcProviderError(
            'GitHub OAuth is not configured',
            'PROVIDER_NOT_CONFIGURED',
            404
          );
        }
        const url = new URL(GITHUB_ENDPOINTS.authorizationEndpoint);
        url.searchParams.set('client_id', cfg.clientId);
        url.searchParams.set('redirect_uri', redirectUri);
        url.searchParams.set('scope', 'read:user user:email');
        url.searchParams.set('state', params.state);
        if (params.codeChallenge) {
          url.searchParams.set('code_challenge', params.codeChallenge);
          url.searchParams.set('code_challenge_method', 'S256');
        }
        return url.toString();
      }

      case 'apple': {
        const cfg = this.config.providers.apple;
        if (!cfg) {
          throw new OidcProviderError(
            'Apple OIDC is not configured',
            'PROVIDER_NOT_CONFIGURED',
            404
          );
        }
        const discovery = await this.getDiscoveryDocument(APPLE_DISCOVERY_URL);
        const endpoint =
          discovery.authorization_endpoint ??
          APPLE_FALLBACK_ENDPOINTS.authorizationEndpoint;
        const url = new URL(endpoint);
        url.searchParams.set('client_id', cfg.clientId);
        url.searchParams.set('redirect_uri', redirectUri);
        url.searchParams.set('response_type', 'code');
        url.searchParams.set('response_mode', 'form_post');
        url.searchParams.set('scope', 'openid name email');
        url.searchParams.set('state', params.state);
        url.searchParams.set('nonce', params.nonce);
        return url.toString();
      }

      case 'meta': {
        const cfg = this.config.providers.meta;
        if (!cfg) {
          throw new OidcProviderError(
            'Meta OIDC is not configured',
            'PROVIDER_NOT_CONFIGURED',
            404
          );
        }
        const url = new URL(META_ENDPOINTS.authorizationEndpoint);
        url.searchParams.set('client_id', cfg.clientId);
        url.searchParams.set('redirect_uri', redirectUri);
        url.searchParams.set('response_type', 'code');
        url.searchParams.set('scope', 'openid email public_profile');
        url.searchParams.set('state', params.state);
        url.searchParams.set('nonce', params.nonce);
        if (params.codeChallenge) {
          url.searchParams.set('code_challenge', params.codeChallenge);
          url.searchParams.set('code_challenge_method', 'S256');
        }
        return url.toString();
      }
    }
  }

  private async verifyOidcTokenAndNonce(params: {
    idToken: string;
    jwksUri: string;
    issuer: string | string[];
    audience: string;
    expectedNonce: string;
  }): Promise<JWTPayload> {
    let payload: JWTPayload;
    try {
      payload = await this.verifyIdTokenFn({
        idToken: params.idToken,
        jwksUri: params.jwksUri,
        issuer: params.issuer,
        audience: params.audience,
      });
    } catch (err) {
      throw new OidcProviderError(
        'Failed to verify OIDC ID token',
        'INVALID_ID_TOKEN',
        401,
        { cause: err }
      );
    }

    const tokenNonce = asNonEmptyString(payload.nonce);
    if (
      !tokenNonce ||
      !timingSafeStringEqual(tokenNonce, params.expectedNonce)
    ) {
      throw new OidcProviderError(
        'OIDC ID token nonce mismatch',
        'INVALID_ID_TOKEN_NONCE',
        401
      );
    }

    return payload;
  }

  async exchangeCode(
    provider: OidcProviderId,
    params: {
      code: string;
      codeVerifier: string | null;
      expectedNonce: string;
      appleUserRaw?: string | null;
    }
  ): Promise<VerifiedOidcIdentity> {
    const redirectUri = this.getCallbackUrl(provider);

    switch (provider) {
      case 'google':
        return this.exchangeGoogle(redirectUri, params);
      case 'github':
        return this.exchangeGitHub(redirectUri, params);
      case 'apple':
        return this.exchangeApple(redirectUri, params);
      case 'meta':
        return this.exchangeMeta(redirectUri, params);
    }
  }

  private async exchangeGoogle(
    redirectUri: string,
    params: {
      code: string;
      codeVerifier: string | null;
      expectedNonce: string;
    }
  ): Promise<VerifiedOidcIdentity> {
    const cfg = this.config.providers.google;
    if (!cfg) {
      throw new OidcProviderError(
        'Google OIDC is not configured',
        'PROVIDER_NOT_CONFIGURED',
        404
      );
    }

    const discovery = await this.getDiscoveryDocument(GOOGLE_DISCOVERY_URL);
    const tokenEndpoint =
      discovery.token_endpoint ?? GOOGLE_FALLBACK_ENDPOINTS.tokenEndpoint;
    const jwksUri = discovery.jwks_uri ?? GOOGLE_FALLBACK_ENDPOINTS.jwksUri;
    const discoveredIssuer =
      discovery.issuer || GOOGLE_FALLBACK_ENDPOINTS.issuer;
    const issuer = Array.from(
      new Set([
        discoveredIssuer,
        'https://accounts.google.com',
        'accounts.google.com',
      ])
    );

    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: params.code,
      redirect_uri: redirectUri,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
    });
    if (params.codeVerifier) {
      body.set('code_verifier', params.codeVerifier);
    }

    const { ok, status, data } = await this.fetchJson<{
      id_token?: string;
      error?: string;
    }>(tokenEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
    });

    if (!ok || !data?.id_token) {
      throw new OidcProviderError(
        `Google token exchange failed (status ${status})`,
        'TOKEN_EXCHANGE_FAILED'
      );
    }

    const claims = await this.verifyOidcTokenAndNonce({
      idToken: data.id_token,
      jwksUri,
      issuer,
      audience: cfg.clientId,
      expectedNonce: params.expectedNonce,
    });

    const subject = asNonEmptyString(claims.sub);
    if (!subject) {
      throw new OidcProviderError(
        'Google ID token missing subject claim',
        'INVALID_ID_TOKEN',
        401
      );
    }

    return {
      provider: 'google',
      subject,
      email: asNonEmptyString(claims.email),
      displayName: asNonEmptyString(claims.name),
      avatarUrl: asNonEmptyString(claims.picture),
    };
  }

  private async exchangeGitHub(
    redirectUri: string,
    params: {
      code: string;
      codeVerifier: string | null;
    }
  ): Promise<VerifiedOidcIdentity> {
    const cfg = this.config.providers.github;
    if (!cfg) {
      throw new OidcProviderError(
        'GitHub OAuth is not configured',
        'PROVIDER_NOT_CONFIGURED',
        404
      );
    }

    const body = new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code: params.code,
      redirect_uri: redirectUri,
    });
    if (params.codeVerifier) {
      body.set('code_verifier', params.codeVerifier);
    }

    const tokenRes = await this.fetchJson<{
      access_token?: string;
      error?: string;
    }>(GITHUB_ENDPOINTS.tokenEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
    });

    if (!tokenRes.ok || !tokenRes.data?.access_token) {
      throw new OidcProviderError(
        `GitHub token exchange failed (status ${tokenRes.status})`,
        'TOKEN_EXCHANGE_FAILED'
      );
    }

    const accessToken = tokenRes.data.access_token;
    const authHeaders = {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'VibeSpin',
    };

    const userRes = await this.fetchJson<{
      id?: number | string;
      login?: string;
      name?: string | null;
      email?: string | null;
      avatar_url?: string | null;
    }>(GITHUB_ENDPOINTS.userEndpoint, {
      headers: authHeaders,
    });

    if (!userRes.ok || !userRes.data || userRes.data.id === undefined) {
      throw new OidcProviderError(
        `GitHub userinfo request failed (status ${userRes.status})`,
        'USERINFO_FAILED'
      );
    }

    const subject = String(userRes.data.id).trim();
    if (!subject) {
      throw new OidcProviderError(
        'GitHub user profile missing id',
        'USERINFO_FAILED'
      );
    }

    let email = asNonEmptyString(userRes.data.email);
    if (!email) {
      try {
        const emailsRes = await this.fetchJson<
          Array<{ email?: string; primary?: boolean; verified?: boolean }>
        >(GITHUB_ENDPOINTS.emailsEndpoint, {
          headers: authHeaders,
        });
        if (emailsRes.ok && Array.isArray(emailsRes.data)) {
          const primaryVerified = emailsRes.data.find(
            (item) =>
              item.primary && item.verified && asNonEmptyString(item.email)
          );
          const anyVerified = emailsRes.data.find(
            (item) => item.verified && asNonEmptyString(item.email)
          );
          email =
            asNonEmptyString(primaryVerified?.email) ??
            asNonEmptyString(anyVerified?.email);
        }
      } catch {
        // Email lookup is best-effort if the user denied user:email scope
      }
    }

    return {
      provider: 'github',
      subject,
      email,
      displayName:
        asNonEmptyString(userRes.data.name) ??
        asNonEmptyString(userRes.data.login),
      avatarUrl: asNonEmptyString(userRes.data.avatar_url),
    };
  }

  private async exchangeApple(
    redirectUri: string,
    params: {
      code: string;
      expectedNonce: string;
      appleUserRaw?: string | null;
    }
  ): Promise<VerifiedOidcIdentity> {
    const cfg = this.config.providers.apple;
    if (!cfg) {
      throw new OidcProviderError(
        'Apple OIDC is not configured',
        'PROVIDER_NOT_CONFIGURED',
        404
      );
    }

    const discovery = await this.getDiscoveryDocument(APPLE_DISCOVERY_URL);
    const tokenEndpoint =
      discovery.token_endpoint ?? APPLE_FALLBACK_ENDPOINTS.tokenEndpoint;
    const jwksUri = discovery.jwks_uri ?? APPLE_FALLBACK_ENDPOINTS.jwksUri;
    const issuer = discovery.issuer || APPLE_FALLBACK_ENDPOINTS.issuer;

    const clientSecret =
      'clientSecret' in cfg
        ? cfg.clientSecret
        : await createAppleClientSecret(cfg);

    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: params.code,
      redirect_uri: redirectUri,
      client_id: cfg.clientId,
      client_secret: clientSecret,
    });

    const { ok, status, data } = await this.fetchJson<{
      id_token?: string;
      error?: string;
    }>(tokenEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
    });

    if (!ok || !data?.id_token) {
      throw new OidcProviderError(
        `Apple token exchange failed (status ${status})`,
        'TOKEN_EXCHANGE_FAILED'
      );
    }

    const claims = await this.verifyOidcTokenAndNonce({
      idToken: data.id_token,
      jwksUri,
      issuer,
      audience: cfg.clientId,
      expectedNonce: params.expectedNonce,
    });

    const subject = asNonEmptyString(claims.sub);
    if (!subject) {
      throw new OidcProviderError(
        'Apple ID token missing subject claim',
        'INVALID_ID_TOKEN',
        401
      );
    }

    const appleUser = parseAppleUserPayload(params.appleUserRaw);

    return {
      provider: 'apple',
      subject,
      email: asNonEmptyString(claims.email) ?? appleUser.email,
      displayName: appleUser.displayName,
      avatarUrl: null,
    };
  }

  private async exchangeMeta(
    redirectUri: string,
    params: {
      code: string;
      codeVerifier: string | null;
      expectedNonce: string;
    }
  ): Promise<VerifiedOidcIdentity> {
    const cfg = this.config.providers.meta;
    if (!cfg) {
      throw new OidcProviderError(
        'Meta OIDC is not configured',
        'PROVIDER_NOT_CONFIGURED',
        404
      );
    }

    const body = new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code: params.code,
      redirect_uri: redirectUri,
    });
    if (params.codeVerifier) {
      body.set('code_verifier', params.codeVerifier);
    }

    const tokenRes = await this.fetchJson<{
      access_token?: string;
      id_token?: string;
      error?: unknown;
    }>(META_ENDPOINTS.tokenEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
    });

    if (
      !tokenRes.ok ||
      (!tokenRes.data?.id_token && !tokenRes.data?.access_token)
    ) {
      throw new OidcProviderError(
        `Meta token exchange failed (status ${tokenRes.status})`,
        'TOKEN_EXCHANGE_FAILED'
      );
    }

    let subject: string | null = null;
    let email: string | null = null;
    let displayName: string | null = null;
    let avatarUrl: string | null = null;

    if (tokenRes.data.id_token) {
      const discovery = await this.getDiscoveryDocument(META_DISCOVERY_URL);
      const jwksUri = discovery.jwks_uri ?? META_ENDPOINTS.jwksUri;
      const issuer = discovery.issuer || META_ENDPOINTS.issuer;

      const claims = await this.verifyOidcTokenAndNonce({
        idToken: tokenRes.data.id_token,
        jwksUri,
        issuer,
        audience: cfg.clientId,
        expectedNonce: params.expectedNonce,
      });

      subject = asNonEmptyString(claims.sub);
      if (!subject) {
        throw new OidcProviderError(
          'Meta ID token missing subject claim',
          'INVALID_ID_TOKEN',
          401
        );
      }

      email = asNonEmptyString(claims.email);
      displayName = asNonEmptyString(claims.name);
      avatarUrl = extractMetaPictureUrl(claims.picture);
    }

    const needsProfileFetch =
      tokenRes.data.access_token &&
      (!subject || !displayName || !email || !avatarUrl);

    if (needsProfileFetch && tokenRes.data.access_token) {
      try {
        const profileRes = await this.fetchJson<{
          id?: string;
          name?: string;
          email?: string;
          picture?: unknown;
        }>(META_ENDPOINTS.userEndpoint, {
          headers: {
            Authorization: `Bearer ${tokenRes.data.access_token}`,
            Accept: 'application/json',
          },
        });

        if (profileRes.ok && profileRes.data) {
          if (!subject) {
            subject = asNonEmptyString(profileRes.data.id);
          }
          displayName ??= asNonEmptyString(profileRes.data.name);
          email ??= asNonEmptyString(profileRes.data.email);
          avatarUrl ??= extractMetaPictureUrl(profileRes.data.picture);
        } else if (!subject) {
          throw new OidcProviderError(
            `Meta userinfo request failed (status ${profileRes.status})`,
            'USERINFO_FAILED'
          );
        }
      } catch (err) {
        if (!subject) {
          if (err instanceof OidcProviderError) {
            throw err;
          }
          throw new OidcProviderError(
            'Meta userinfo request failed',
            'USERINFO_FAILED',
            502,
            { cause: err }
          );
        }
      }
    }

    if (!subject) {
      throw new OidcProviderError(
        'Meta authentication did not return a valid subject identifier',
        'USERINFO_FAILED'
      );
    }

    return {
      provider: 'meta',
      subject,
      email,
      displayName,
      avatarUrl,
    };
  }
}
