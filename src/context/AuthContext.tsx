import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  buildLoginUrl,
  formatAuthErrorMessage,
  parseAuthMeResponse,
  readAuthErrorFromSearch,
  stripAuthErrorFromLocation,
  type AuthenticatedUser,
  type AuthStatus,
  type OidcProviderId,
} from '../types/auth';

export interface AuthContextValue {
  status: AuthStatus;
  user: AuthenticatedUser | null;
  providers: OidcProviderId[];
  authError: string | null;
  authErrorCode: string | null;
  isLoggingOut: boolean;
  logoutError: string | null;
  refresh: () => Promise<void>;
  logout: () => Promise<boolean>;
  clearAuthError: () => void;
  clearLogoutError: () => void;
  getLoginUrl: (provider: OidcProviderId) => string;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function useOptionalAuthContext(): AuthContextValue | null {
  return useContext(AuthContext);
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}

interface AuthProviderProps {
  children: React.ReactNode;
}

interface SessionSnapshot {
  status: AuthStatus;
  user: AuthenticatedUser | null;
  providers: OidcProviderId[];
}

const INITIAL_SESSION: SessionSnapshot = {
  status: 'loading',
  user: null,
  providers: [],
};

const UNAVAILABLE_SESSION: SessionSnapshot = {
  status: 'unavailable',
  user: null,
  providers: [],
};

export function AuthProvider({ children }: AuthProviderProps) {
  const [session, setSession] = useState<SessionSnapshot>(INITIAL_SESSION);
  const [authErrorCode, setAuthErrorCode] = useState<string | null>(() => {
    if (typeof window === 'undefined') {
      return null;
    }
    return readAuthErrorFromSearch(window.location.search);
  });
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);

  const isMountedRef = useRef(true);
  const isLoggingOutRef = useRef(false);
  const activeFetchControllerRef = useRef<AbortController | null>(null);

  // Scrub ?auth_error= from the URL without touching other params (e.g. ?wheel=)
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const cleaned = stripAuthErrorFromLocation(window.location);
    if (cleaned !== null) {
      window.history.replaceState(window.history.state, '', cleaned);
    }
  }, []);

  const abortActiveFetch = useCallback(() => {
    activeFetchControllerRef.current?.abort();
    activeFetchControllerRef.current = null;
  }, []);

  const fetchSession = useCallback(async () => {
    abortActiveFetch();

    if (typeof globalThis.fetch !== 'function') {
      if (isMountedRef.current) {
        setSession(UNAVAILABLE_SESSION);
      }
      return;
    }

    const controller = new AbortController();
    activeFetchControllerRef.current = controller;

    try {
      const response = await globalThis.fetch('/api/auth/me', {
        method: 'GET',
        credentials: 'same-origin',
        headers: {
          Accept: 'application/json',
        },
        signal: controller.signal,
      });

      if (controller.signal.aborted || !isMountedRef.current) {
        return;
      }

      if (!response.ok) {
        setSession(UNAVAILABLE_SESSION);
        return;
      }

      const contentType = response.headers?.get('content-type') ?? '';
      if (contentType && !contentType.toLowerCase().includes('json')) {
        setSession(UNAVAILABLE_SESSION);
        return;
      }

      const data: unknown = await response.json();
      if (controller.signal.aborted || !isMountedRef.current) {
        return;
      }

      const parsed = parseAuthMeResponse(data);
      if (!parsed) {
        setSession(UNAVAILABLE_SESSION);
        return;
      }

      if (parsed.authenticated && parsed.user) {
        setSession({
          status: 'authenticated',
          user: parsed.user,
          providers: parsed.providers,
        });
        setAuthErrorCode(null);
      } else {
        setSession({
          status: 'unauthenticated',
          user: null,
          providers: parsed.providers,
        });
      }
    } catch {
      if (controller.signal.aborted || !isMountedRef.current) {
        return;
      }
      setSession(UNAVAILABLE_SESSION);
    }
  }, [abortActiveFetch]);

  useEffect(() => {
    isMountedRef.current = true;
    void fetchSession();

    return () => {
      isMountedRef.current = false;
      abortActiveFetch();
    };
  }, [fetchSession, abortActiveFetch]);

  const refresh = useCallback(async () => {
    if (isMountedRef.current) {
      setSession((prev) => ({
        ...prev,
        status: 'loading',
      }));
    }
    await fetchSession();
  }, [fetchSession]);

  const logout = useCallback(async (): Promise<boolean> => {
    if (isLoggingOutRef.current) {
      return false;
    }

    isLoggingOutRef.current = true;
    abortActiveFetch();
    setIsLoggingOut(true);
    setLogoutError(null);

    try {
      if (typeof globalThis.fetch !== 'function') {
        if (isMountedRef.current) {
          setLogoutError('Could not sign out right now. Please try again.');
        }
        return false;
      }

      const response = await globalThis.fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          Accept: 'application/json',
        },
      });

      if (!isMountedRef.current) {
        return response.ok;
      }

      if (!response.ok) {
        setLogoutError('Could not sign out right now. Please try again.');
        return false;
      }

      abortActiveFetch();
      setSession((prev) => ({
        status: 'unauthenticated',
        user: null,
        providers: prev.providers,
      }));
      setLogoutError(null);
      return true;
    } catch {
      if (isMountedRef.current) {
        setLogoutError('Could not sign out right now. Please try again.');
      }
      return false;
    } finally {
      isLoggingOutRef.current = false;
      if (isMountedRef.current) {
        setIsLoggingOut(false);
      }
    }
  }, [abortActiveFetch]);

  const clearAuthError = useCallback(() => {
    setAuthErrorCode(null);
  }, []);

  const clearLogoutError = useCallback(() => {
    setLogoutError(null);
  }, []);

  const getLoginUrl = useCallback((provider: OidcProviderId): string => {
    if (typeof window === 'undefined') {
      return `/api/auth/login/${provider}`;
    }
    return buildLoginUrl(provider, window.location);
  }, []);

  const authError = useMemo(
    () => (authErrorCode ? formatAuthErrorMessage(authErrorCode) : null),
    [authErrorCode]
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      status: session.status,
      user: session.user,
      providers: session.providers,
      authError,
      authErrorCode,
      isLoggingOut,
      logoutError,
      refresh,
      logout,
      clearAuthError,
      clearLogoutError,
      getLoginUrl,
    }),
    [
      session,
      authError,
      authErrorCode,
      isLoggingOut,
      logoutError,
      refresh,
      logout,
      clearAuthError,
      clearLogoutError,
      getLoginUrl,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
