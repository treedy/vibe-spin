import { randomBytes } from 'node:crypto';
import type { AuthConfig, OidcProviderId } from '../config.js';
import type { Queryable } from '../db/pool.js';
import {
  decryptTransaction,
  deriveEncryptionKey,
  encryptTransaction,
  generatePkcePair,
  generateRandomToken,
  sanitizeReturnTo,
  timingSafeStringEqual,
  type OAuthTransaction,
} from './crypto.js';
import {
  OidcProviderRegistry,
  type OidcProviderRegistryOptions,
} from './providers.js';
import {
  PostgresAuthRepository,
  type AuthRepository,
  type AuthenticatedUser,
  type CreatedSession,
} from './repository.js';

export const OAUTH_TRANSACTION_TTL_SECONDS = 10 * 60;

export interface AuthServiceOptions {
  repository?: AuthRepository | undefined;
  providers?: OidcProviderRegistry | undefined;
  providerRegistryOptions?: OidcProviderRegistryOptions | undefined;
  now?: (() => number) | undefined;
}

export interface TransactionCookieAttributes {
  sameSite: 'Lax' | 'None';
  secure: boolean;
}

export interface StartLoginResult {
  authorizationUrl: string;
  transactionCookieValue: string;
  transactionCookieAttributes: TransactionCookieAttributes;
}

export interface CompleteCallbackParams {
  provider: OidcProviderId;
  transactionCookieValue: string | undefined;
  state: string | undefined;
  code: string | undefined;
  appleUserRaw?: string | null | undefined;
  existingSessionToken?: string | undefined;
}

export interface CompleteCallbackResult {
  user: AuthenticatedUser;
  session: CreatedSession;
  redirectTo: string;
}

export class AuthStateError extends Error {
  readonly code: string;

  constructor(message: string, code: string = 'INVALID_AUTH_STATE') {
    super(message);
    this.name = 'AuthStateError';
    this.code = code;
  }
}

export class AuthService {
  readonly config: AuthConfig;
  readonly providers: OidcProviderRegistry;
  readonly repository: AuthRepository;
  readonly transactionCookieName: string;
  private readonly encryptionKey: Buffer;
  private readonly now: () => number;

  constructor(
    db: Queryable,
    config: AuthConfig,
    options: AuthServiceOptions = {}
  ) {
    this.config = config;
    this.now = options.now ?? (() => Date.now());
    this.repository =
      options.repository ?? new PostgresAuthRepository(db, { now: this.now });
    this.providers =
      options.providers ??
      new OidcProviderRegistry(config, {
        ...options.providerRegistryOptions,
        now: this.now,
      });
    this.transactionCookieName = `${config.sessionCookieName}_oauth`;
    this.encryptionKey = deriveEncryptionKey(
      config.stateSecret ?? randomBytes(32)
    );
  }

  getEnabledProviders(): OidcProviderId[] {
    return this.providers.getEnabledProviders();
  }

  isProviderEnabled(provider: OidcProviderId): boolean {
    return this.providers.isEnabled(provider);
  }

  getTransactionCookieAttributes(
    provider: OidcProviderId
  ): TransactionCookieAttributes {
    // Apple callbacks arrive via cross-site POST (form_post), which requires
    // SameSite=None; Secure so browsers attach the transaction cookie.
    let isHttpsPublicUrl = false;
    try {
      isHttpsPublicUrl = new URL(this.config.publicUrl).protocol === 'https:';
    } catch {
      isHttpsPublicUrl = false;
    }

    if (
      this.providers.usesFormPostCallback(provider) &&
      (isHttpsPublicUrl || this.config.cookieSecure)
    ) {
      return { sameSite: 'None', secure: true };
    }

    return { sameSite: 'Lax', secure: this.config.cookieSecure };
  }

  async startLogin(
    provider: OidcProviderId,
    returnTo?: string
  ): Promise<StartLoginResult> {
    const state = generateRandomToken(32);
    const nonce = generateRandomToken(32);
    const pkce = this.providers.usesPkce(provider) ? generatePkcePair() : null;
    const redirectTo = sanitizeReturnTo(
      returnTo,
      this.config.postLoginRedirectUrl
    );

    const authorizationUrl = await this.providers.createAuthorizationUrl(
      provider,
      {
        state,
        nonce,
        codeChallenge: pkce?.codeChallenge ?? null,
      }
    );

    const transaction: OAuthTransaction = {
      provider,
      state,
      nonce,
      codeVerifier: pkce?.codeVerifier ?? null,
      redirectTo,
      expiresAt: this.now() + OAUTH_TRANSACTION_TTL_SECONDS * 1000,
    };

    const transactionCookieValue = encryptTransaction(
      transaction,
      this.encryptionKey
    );

    const transactionCookieAttributes =
      this.getTransactionCookieAttributes(provider);

    return {
      authorizationUrl,
      transactionCookieValue,
      transactionCookieAttributes,
    };
  }

  readTransaction(cookieValue: string | undefined): OAuthTransaction | null {
    if (!cookieValue) {
      return null;
    }
    return decryptTransaction(cookieValue, this.encryptionKey, this.now());
  }

  async completeCallback(
    params: CompleteCallbackParams
  ): Promise<CompleteCallbackResult> {
    const tx = this.readTransaction(params.transactionCookieValue);
    if (!tx) {
      throw new AuthStateError(
        'Missing, invalid, or expired OAuth transaction cookie'
      );
    }

    if (tx.provider !== params.provider) {
      throw new AuthStateError('OAuth transaction provider mismatch');
    }

    if (!params.state || !timingSafeStringEqual(tx.state, params.state)) {
      throw new AuthStateError('OAuth state parameter mismatch');
    }

    if (!params.code || params.code.trim() === '') {
      throw new AuthStateError(
        'Missing authorization code in callback',
        'MISSING_AUTH_CODE'
      );
    }

    const identity = await this.providers.exchangeCode(params.provider, {
      code: params.code,
      codeVerifier: tx.codeVerifier,
      expectedNonce: tx.nonce,
      appleUserRaw: params.appleUserRaw ?? null,
    });

    const user = await this.repository.upsertUserFromIdentity(identity);
    if (params.existingSessionToken) {
      await this.repository.deleteSessionByToken(params.existingSessionToken);
    }
    const session = await this.repository.createSession(
      user.id,
      this.config.sessionTtlSeconds
    );

    return {
      user,
      session,
      redirectTo: tx.redirectTo,
    };
  }

  async getUserBySessionToken(
    rawToken: string | undefined
  ): Promise<AuthenticatedUser | null> {
    if (!rawToken) {
      return null;
    }
    return this.repository.findUserBySessionToken(rawToken);
  }

  async logout(rawToken: string | undefined): Promise<void> {
    if (!rawToken) {
      return;
    }
    await this.repository.deleteSessionByToken(rawToken);
  }

  async deleteExpiredSessions(): Promise<number> {
    return this.repository.deleteExpiredSessions();
  }
}
