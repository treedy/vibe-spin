export type OidcProviderId = 'google' | 'github' | 'apple' | 'meta';

export const OIDC_PROVIDERS: readonly OidcProviderId[] = [
  'google',
  'github',
  'apple',
  'meta',
] as const;

export interface AuthenticatedUser {
  id: string;
  displayName: string | null;
  avatarUrl: string | null;
  email: string | null;
  providers: OidcProviderId[];
}

export interface AuthMeResponse {
  authenticated: boolean;
  user: AuthenticatedUser | null;
  providers: OidcProviderId[];
}

export type AuthStatus =
  | 'loading'
  | 'authenticated'
  | 'unauthenticated'
  | 'unavailable';

export interface OidcProviderMeta {
  id: OidcProviderId;
  name: string;
  actionLabel: string;
}

export const OIDC_PROVIDER_META: Readonly<
  Record<OidcProviderId, OidcProviderMeta>
> = {
  google: {
    id: 'google',
    name: 'Google',
    actionLabel: 'Continue with Google',
  },
  github: {
    id: 'github',
    name: 'GitHub',
    actionLabel: 'Continue with GitHub',
  },
  apple: {
    id: 'apple',
    name: 'Apple',
    actionLabel: 'Continue with Apple',
  },
  meta: {
    id: 'meta',
    name: 'Meta',
    actionLabel: 'Continue with Meta',
  },
};

export function isOidcProviderId(value: unknown): value is OidcProviderId {
  return (
    typeof value === 'string' &&
    (OIDC_PROVIDERS as readonly string[]).includes(value)
  );
}

export function normalizeProviderList(raw: unknown): OidcProviderId[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<OidcProviderId>();
  const result: OidcProviderId[] = [];
  for (const entry of raw) {
    if (isOidcProviderId(entry) && !seen.has(entry)) {
      seen.add(entry);
      result.push(entry);
    }
  }
  return result;
}

function asNullableString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asSafeHttpUrl(value: unknown): string | null {
  const trimmed = asNullableString(value);
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return trimmed;
    }
    return null;
  } catch {
    return null;
  }
}

export function parseAuthMeResponse(data: unknown): AuthMeResponse | null {
  if (typeof data !== 'object' || data === null) {
    return null;
  }
  const record = data as Record<string, unknown>;
  if (
    typeof record.authenticated !== 'boolean' ||
    !Array.isArray(record.providers)
  ) {
    return null;
  }

  const providers = normalizeProviderList(record.providers);

  if (!record.authenticated) {
    return {
      authenticated: false,
      user: null,
      providers,
    };
  }

  if (typeof record.user !== 'object' || record.user === null) {
    return {
      authenticated: false,
      user: null,
      providers,
    };
  }

  const rawUser = record.user as Record<string, unknown>;
  const id = asNullableString(rawUser.id);
  if (!id) {
    return {
      authenticated: false,
      user: null,
      providers,
    };
  }

  return {
    authenticated: true,
    user: {
      id,
      displayName: asNullableString(rawUser.displayName),
      avatarUrl: asSafeHttpUrl(rawUser.avatarUrl),
      email: asNullableString(rawUser.email),
      providers: normalizeProviderList(rawUser.providers),
    },
    providers,
  };
}

export function getUserDisplayLabel(
  user: Pick<AuthenticatedUser, 'displayName' | 'email'>
): string {
  const displayName = user.displayName?.trim();
  if (displayName) {
    return displayName;
  }
  const email = user.email?.trim();
  if (email) {
    return email;
  }
  return 'Signed-in user';
}

export function getUserInitials(
  user: Pick<AuthenticatedUser, 'displayName' | 'email'>
): string {
  const name = user.displayName?.trim();
  if (name) {
    const parts = name.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      const first = parts[0]![0] ?? '';
      const last = parts[parts.length - 1]![0] ?? '';
      return (first + last).toUpperCase();
    }
    if (parts.length === 1) {
      return parts[0]!.slice(0, 2).toUpperCase();
    }
  }

  const email = user.email?.trim();
  if (email) {
    const localPart = email.split('@')[0] ?? '';
    const segments = localPart.split(/[._-]+/).filter(Boolean);
    if (segments.length >= 2) {
      const first = segments[0]![0] ?? '';
      const second = segments[1]![0] ?? '';
      return (first + second).toUpperCase();
    }
    if (localPart.length > 0) {
      return localPart.slice(0, 2).toUpperCase();
    }
  }

  return '';
}

const AUTH_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  access_denied:
    'Sign-in was canceled. You can keep using VibeSpin locally or try again anytime.',
  invalid_auth_state:
    'Your sign-in session expired or could not be verified. Please try again.',
  missing_auth_code:
    'Sign-in did not return an authorization code. Please try again.',
  provider_not_configured:
    'That sign-in provider is not currently enabled on this server.',
  unknown_provider: 'That sign-in provider is not recognized.',
  token_exchange_failed:
    'Could not complete sign-in with the provider. Please try again.',
  oidc_exchange_failed:
    'Could not complete sign-in with the provider. Please try again.',
  oidc_discovery_failed:
    'Could not reach the sign-in provider right now. Please try again.',
  invalid_id_token:
    'We could not verify your sign-in credentials. Please try again.',
  invalid_id_token_nonce:
    'We could not verify your sign-in session. Please try again.',
  userinfo_failed:
    'Could not load your account profile from the provider. Please try again.',
  auth_failed: 'Sign-in could not be completed. Please try again.',
};

export function formatAuthErrorMessage(code: string): string {
  const normalized = code.trim().toLowerCase();
  return (
    AUTH_ERROR_MESSAGES[normalized] ??
    'Sign-in could not be completed. Please try again.'
  );
}

export function readAuthErrorFromSearch(search: string): string | null {
  const params = new URLSearchParams(search);
  const raw = params.get('auth_error');
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function stripAuthErrorFromLocation(
  loc: Pick<Location, 'pathname' | 'search' | 'hash'>
): string | null {
  const params = new URLSearchParams(loc.search);
  if (!params.has('auth_error')) {
    return null;
  }
  params.delete('auth_error');
  const nextSearch = params.toString();
  const pathname = loc.pathname || '/';
  return `${pathname}${nextSearch ? `?${nextSearch}` : ''}${loc.hash || ''}`;
}

export function buildLoginUrl(
  provider: OidcProviderId,
  loc: Pick<Location, 'pathname' | 'search' | 'hash'> = window.location
): string {
  const params = new URLSearchParams(loc.search);
  params.delete('auth_error');
  const nextSearch = params.toString();
  const pathname = loc.pathname || '/';
  const returnTo = `${pathname}${nextSearch ? `?${nextSearch}` : ''}${loc.hash || ''}`;
  return `/api/auth/login/${provider}?returnTo=${encodeURIComponent(returnTo)}`;
}
