import React from 'react';
import { renderHook, act, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { AuthProvider, useAuth } from './useAuth';
import {
  buildLoginUrl,
  formatAuthErrorMessage,
  getUserInitials,
  parseAuthMeResponse,
  stripAuthErrorFromLocation,
} from '../types/auth';

function createJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function wrapper({ children }: { children: React.ReactNode }) {
  return <AuthProvider>{children}</AuthProvider>;
}

describe('auth utilities', () => {
  it('derives initials from full name, single name, email, or returns empty string', () => {
    expect(getUserInitials({ displayName: 'Ada Lovelace', email: null })).toBe(
      'AL'
    );
    expect(getUserInitials({ displayName: 'Cher', email: null })).toBe('CH');
    expect(
      getUserInitials({ displayName: null, email: 'jane.doe@example.com' })
    ).toBe('JD');
    expect(
      getUserInitials({ displayName: null, email: 'alex@example.com' })
    ).toBe('AL');
    expect(getUserInitials({ displayName: null, email: null })).toBe('');
  });

  it('validates /api/auth/me response shapes strictly', () => {
    expect(parseAuthMeResponse(null)).toBeNull();
    expect(parseAuthMeResponse({ ok: true })).toBeNull();
    expect(
      parseAuthMeResponse({
        authenticated: false,
        user: null,
        providers: ['google', 'unknown', 'google', 'github'],
      })
    ).toEqual({
      authenticated: false,
      user: null,
      providers: ['google', 'github'],
    });
    expect(
      parseAuthMeResponse({
        authenticated: true,
        user: {
          id: 'u1',
          displayName: 'Ada',
          avatarUrl: 'https://cdn.example.com/ada.png',
          email: 'ada@example.com',
          providers: ['github', 'invalid'],
        },
        providers: ['google', 'github'],
      })
    ).toEqual({
      authenticated: true,
      user: {
        id: 'u1',
        displayName: 'Ada',
        avatarUrl: 'https://cdn.example.com/ada.png',
        email: 'ada@example.com',
        providers: ['github'],
      },
      providers: ['google', 'github'],
    });
  });

  it('normalizes unsafe or invalid avatarUrl schemes to null while allowing http/https', () => {
    const unsafeUrls = [
      'javascript:alert(1)',
      'data:image/png;base64,AAAA',
      'blob:https://example.com/1234',
      '/relative/avatar.png',
      '//protocol-relative.example.com/a.png',
      'not a valid url',
    ];

    for (const unsafeUrl of unsafeUrls) {
      const parsed = parseAuthMeResponse({
        authenticated: true,
        user: {
          id: 'u1',
          displayName: 'Ada',
          avatarUrl: unsafeUrl,
          email: null,
          providers: ['google'],
        },
        providers: ['google'],
      });
      expect(parsed?.user?.avatarUrl).toBeNull();
    }

    const httpParsed = parseAuthMeResponse({
      authenticated: true,
      user: {
        id: 'u1',
        displayName: 'Ada',
        avatarUrl: 'http://localhost:3001/avatar.png',
        email: null,
        providers: ['google'],
      },
      providers: ['google'],
    });
    expect(httpParsed?.user?.avatarUrl).toBe(
      'http://localhost:3001/avatar.png'
    );
  });

  it('strips auth_error while preserving other query params and hash', () => {
    expect(
      stripAuthErrorFromLocation({
        pathname: '/',
        search: '?wheel=abc123&auth_error=access_denied',
        hash: '#spin',
      })
    ).toBe('/?wheel=abc123#spin');

    expect(
      stripAuthErrorFromLocation({
        pathname: '/app',
        search: '?auth_error=invalid_auth_state',
        hash: '',
      })
    ).toBe('/app');

    expect(
      stripAuthErrorFromLocation({
        pathname: '/',
        search: '?wheel=abc123',
        hash: '',
      })
    ).toBeNull();
  });

  it('builds login URLs with encoded returnTo excluding auth_error', () => {
    const url = buildLoginUrl('google', {
      pathname: '/wheels/lunch',
      search: '?wheel=xyz&auth_error=access_denied',
      hash: '#top',
    });
    expect(url).toBe(
      '/api/auth/login/google?returnTo=%2Fwheels%2Flunch%3Fwheel%3Dxyz%23top'
    );
  });

  it('maps known and unknown auth error codes to friendly messages', () => {
    expect(formatAuthErrorMessage('access_denied')).toMatch(/canceled/i);
    expect(formatAuthErrorMessage('invalid_auth_state')).toMatch(/expired/i);
    expect(formatAuthErrorMessage('oidc_exchange_failed')).toMatch(
      /complete sign-in/i
    );
    expect(formatAuthErrorMessage('some_future_error')).toMatch(
      /could not be completed/i
    );
  });
});

describe('useAuth / AuthProvider', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState(null, '', '/');
  });

  it('throws when used outside AuthProvider', () => {
    const consoleErrorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    expect(() => renderHook(() => useAuth())).toThrow(
      /must be used within an AuthProvider/i
    );

    consoleErrorSpy.mockRestore();
  });

  it('fetches /api/auth/me on mount and resolves unauthenticated state', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      createJsonResponse({
        authenticated: false,
        user: null,
        providers: ['google', 'github', 'apple', 'meta'],
      })
    );

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => {
      expect(result.current.status).toBe('unauthenticated');
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/auth/me',
      expect.objectContaining({
        method: 'GET',
        credentials: 'same-origin',
      })
    );
    expect(result.current.user).toBeNull();
    expect(result.current.providers).toEqual([
      'google',
      'github',
      'apple',
      'meta',
    ]);
  });

  it('resolves authenticated user state from /api/auth/me', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      createJsonResponse({
        authenticated: true,
        user: {
          id: 'user-1',
          displayName: 'Grace Hopper',
          avatarUrl: 'https://example.com/grace.png',
          email: 'grace@example.com',
          providers: ['github'],
        },
        providers: ['google', 'github'],
      })
    );

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => {
      expect(result.current.status).toBe('authenticated');
    });

    expect(result.current.user).toEqual({
      id: 'user-1',
      displayName: 'Grace Hopper',
      avatarUrl: 'https://example.com/grace.png',
      email: 'grace@example.com',
      providers: ['github'],
    });
    expect(result.current.providers).toEqual(['google', 'github']);
  });

  it('handles unreachable backend, HTTP 500, and non-JSON fallbacks gracefully without console errors', async () => {
    const consoleErrorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('Network error'));

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => {
      expect(result.current.status).toBe('unavailable');
    });
    expect(result.current.user).toBeNull();
    expect(result.current.providers).toEqual([]);
    expect(consoleErrorSpy).not.toHaveBeenCalled();

    // HTTP 500 -> unavailable
    fetchSpy.mockResolvedValueOnce(
      createJsonResponse({ error: 'Internal Server Error' }, 500)
    );

    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.status).toBe('unavailable');

    // Retry when SPA returns HTML instead of JSON -> unavailable
    fetchSpy.mockResolvedValueOnce(
      new Response('<!doctype html><html></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })
    );

    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.status).toBe('unavailable');

    // Retry succeeds once backend comes online
    fetchSpy.mockResolvedValueOnce(
      createJsonResponse({
        authenticated: false,
        user: null,
        providers: ['google'],
      })
    );

    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.status).toBe('unauthenticated');
    expect(result.current.providers).toEqual(['google']);
  });

  it('aborts in-flight /api/auth/me request on unmount', () => {
    let capturedSignal: AbortSignal | undefined;
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(
      (_input, init) =>
        new Promise<Response>(() => {
          capturedSignal = init?.signal ?? undefined;
        })
    );

    const { unmount } = renderHook(() => useAuth(), { wrapper });
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(false);

    unmount();
    expect(capturedSignal?.aborted).toBe(true);
  });

  it('logs out via POST /api/auth/logout, handles HTTP and network failures, and guards double-submit', async () => {
    let resolveLogout!: (res: Response) => void;
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        createJsonResponse({
          authenticated: true,
          user: {
            id: 'user-2',
            displayName: 'Alan Turing',
            avatarUrl: null,
            email: 'alan@example.com',
            providers: ['google'],
          },
          providers: ['google', 'github'],
        })
      )
      .mockResolvedValueOnce(createJsonResponse({ error: 'Server down' }, 500))
      .mockRejectedValueOnce(new TypeError('Offline'))
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveLogout = resolve;
          })
      );

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => {
      expect(result.current.status).toBe('authenticated');
    });

    // HTTP 500 failure
    let ok = true;
    await act(async () => {
      ok = await result.current.logout();
    });
    expect(ok).toBe(false);
    expect(result.current.status).toBe('authenticated');
    expect(result.current.logoutError).toMatch(/could not sign out/i);

    // Network rejection failure
    await act(async () => {
      ok = await result.current.logout();
    });
    expect(ok).toBe(false);
    expect(result.current.status).toBe('authenticated');
    expect(result.current.logoutError).toMatch(/could not sign out/i);

    // Concurrent double-submit guard: only 1 POST issued while in flight
    let firstPromise!: Promise<boolean>;
    let secondResult = true;
    act(() => {
      firstPromise = result.current.logout();
    });
    await act(async () => {
      secondResult = await result.current.logout();
    });
    expect(secondResult).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(4);

    await act(async () => {
      resolveLogout(createJsonResponse({ ok: true }, 200));
      ok = await firstPromise;
    });

    expect(ok).toBe(true);
    expect(result.current.status).toBe('unauthenticated');
    expect(result.current.user).toBeNull();
    expect(result.current.logoutError).toBeNull();
    expect(result.current.providers).toEqual(['google', 'github']);

    expect(fetchSpy).toHaveBeenNthCalledWith(
      2,
      '/api/auth/logout',
      expect.objectContaining({
        method: 'POST',
        credentials: 'same-origin',
      })
    );
  });

  it('aborts an in-flight /api/auth/me request when logout starts', async () => {
    let secondMeSignal: AbortSignal | undefined;
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        createJsonResponse({
          authenticated: true,
          user: {
            id: 'user-3',
            displayName: 'Katherine Johnson',
            avatarUrl: null,
            email: null,
            providers: ['google'],
          },
          providers: ['google'],
        })
      )
      .mockImplementationOnce(
        (_input, init) =>
          new Promise<Response>(() => {
            secondMeSignal = init?.signal ?? undefined;
          })
      )
      .mockResolvedValueOnce(createJsonResponse({ ok: true }, 200));

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => {
      expect(result.current.status).toBe('authenticated');
    });

    act(() => {
      void result.current.refresh();
    });
    expect(secondMeSignal?.aborted).toBe(false);

    await act(async () => {
      await result.current.logout();
    });
    expect(secondMeSignal?.aborted).toBe(true);
    expect(result.current.status).toBe('unauthenticated');
  });

  it('handles unmounting cleanly while logout is in flight', async () => {
    const consoleErrorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    let resolveLogout!: (res: Response) => void;
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        createJsonResponse({
          authenticated: true,
          user: {
            id: 'user-4',
            displayName: 'Ada',
            avatarUrl: null,
            email: null,
            providers: ['google'],
          },
          providers: ['google'],
        })
      )
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveLogout = resolve;
          })
      );

    const { result, unmount } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => {
      expect(result.current.status).toBe('authenticated');
    });

    let logoutPromise!: Promise<boolean>;
    act(() => {
      logoutPromise = result.current.logout();
    });

    unmount();

    await act(async () => {
      resolveLogout(createJsonResponse({ ok: true }, 200));
      const ok = await logoutPromise;
      expect(ok).toBe(true);
    });

    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it('captures ?auth_error= on load and scrubs only auth_error from the URL', async () => {
    window.history.replaceState(
      null,
      '',
      '/?wheel=test123&auth_error=access_denied#section'
    );

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      createJsonResponse({
        authenticated: false,
        user: null,
        providers: ['google'],
      })
    );

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => {
      expect(result.current.status).toBe('unauthenticated');
    });

    expect(result.current.authErrorCode).toBe('access_denied');
    expect(result.current.authError).toMatch(/canceled/i);
    expect(window.location.search).toBe('?wheel=test123');
    expect(window.location.hash).toBe('#section');

    act(() => {
      result.current.clearAuthError();
    });
    expect(result.current.authError).toBeNull();
  });
});
