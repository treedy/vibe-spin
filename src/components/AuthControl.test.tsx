import React from 'react';
import {
  render,
  screen,
  fireEvent,
  waitFor,
  act,
} from '@testing-library/react';
import { describe, test, beforeEach, afterEach, expect, vi } from 'vitest';
import { AuthProvider } from '../context/AuthContext';
import { AuthControl } from './AuthControl';

function createJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function renderAuthControl(extra?: React.ReactNode) {
  return render(
    <AuthProvider>
      <AuthControl />
      {extra}
    </AuthProvider>
  );
}

describe('AuthControl', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState(null, '', '/');
  });

  test('signed-out state lists enabled OIDC providers with non-root returnTo links and restores focus on Escape', async () => {
    window.history.replaceState(null, '', '/team/standup?wheel=abc123');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      createJsonResponse({
        authenticated: false,
        user: null,
        providers: ['google', 'github', 'apple', 'meta'],
      })
    );

    renderAuthControl();

    const avatarBtn = await screen.findByRole('button', { name: 'Sign in' });
    expect(avatarBtn).toHaveClass('avatar-btn');
    expect(avatarBtn).not.toHaveClass('avatar-btn--authenticated');
    expect(avatarBtn).toHaveAttribute('aria-haspopup', 'dialog');
    expect(avatarBtn).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(avatarBtn);

    expect(
      await screen.findByRole('dialog', { name: 'Sign in' })
    ).toBeInTheDocument();
    expect(avatarBtn).toHaveAttribute('aria-expanded', 'true');
    const closeBtn = screen.getByRole('button', { name: 'Close sign in' });
    await waitFor(() => {
      expect(document.activeElement).toBe(closeBtn);
    });

    const encodedReturnTo = encodeURIComponent('/team/standup?wheel=abc123');
    expect(
      screen.getByRole('link', { name: /continue with google/i })
    ).toHaveAttribute(
      'href',
      `/api/auth/login/google?returnTo=${encodedReturnTo}`
    );
    expect(
      screen.getByRole('link', { name: /continue with github/i })
    ).toHaveAttribute(
      'href',
      `/api/auth/login/github?returnTo=${encodedReturnTo}`
    );
    expect(
      screen.getByRole('link', { name: /continue with apple/i })
    ).toHaveAttribute(
      'href',
      `/api/auth/login/apple?returnTo=${encodedReturnTo}`
    );
    expect(
      screen.getByRole('link', { name: /continue with meta/i })
    ).toHaveAttribute(
      'href',
      `/api/auth/login/meta?returnTo=${encodedReturnTo}`
    );

    fireEvent.keyDown(window, { key: 'Escape' });

    await waitFor(() => {
      expect(
        screen.queryByRole('dialog', { name: 'Sign in' })
      ).not.toBeInTheDocument();
    });
    expect(document.activeElement).toBe(avatarBtn);
  });

  test('renders only providers enabled by the backend', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      createJsonResponse({
        authenticated: false,
        user: null,
        providers: ['google', 'github'],
      })
    );

    renderAuthControl();

    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    await screen.findByRole('dialog', { name: 'Sign in' });

    expect(
      await screen.findByRole('link', { name: /continue with google/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /continue with github/i })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /continue with apple/i })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /continue with meta/i })
    ).not.toBeInTheDocument();
  });

  test('handles unreachable backend gracefully and retries on click', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new Error('Backend offline'))
      .mockResolvedValueOnce(
        createJsonResponse({
          authenticated: false,
          user: null,
          providers: ['google'],
        })
      );

    renderAuthControl();

    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByRole('dialog', { name: 'Sign in' });

    expect(
      await screen.findByText(/sign-in is currently unavailable/i)
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /retry/i }));

    expect(
      await screen.findByRole('link', { name: /continue with google/i })
    ).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  test('shows friendly notice when no providers are configured', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      createJsonResponse({
        authenticated: false,
        user: null,
        providers: [],
      })
    );

    renderAuthControl();

    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByRole('dialog', { name: 'Sign in' });

    expect(
      await screen.findByText(/no sign-in providers are configured/i)
    ).toBeInTheDocument();
  });

  test('ignores unsafe avatarUrl schemes and falls back to initials', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      createJsonResponse({
        authenticated: true,
        user: {
          id: 'u-xss',
          displayName: 'Margaret Hamilton',
          avatarUrl: 'javascript:alert(1)',
          email: 'margaret@example.com',
          providers: ['google'],
        },
        providers: ['google'],
      })
    );

    renderAuthControl();

    const avatarBtn = await screen.findByRole('button', {
      name: 'Account menu for Margaret Hamilton',
    });
    expect(avatarBtn.querySelector('img')).toBeNull();
    expect(avatarBtn).toHaveTextContent('MH');
  });

  test('signed-in state renders avatar with broken-image fallback, account popover, Escape, click-outside, and focus-out dismissal', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      createJsonResponse({
        authenticated: true,
        user: {
          id: 'u-42',
          displayName: 'Ada Lovelace',
          avatarUrl: 'https://example.com/broken-avatar.png',
          email: 'ada@example.com',
          providers: ['google', 'github'],
        },
        providers: ['google', 'github'],
      })
    );

    renderAuthControl(<button type="button">Outside target</button>);

    const avatarBtn = await screen.findByRole('button', {
      name: 'Account menu for Ada Lovelace',
    });
    expect(avatarBtn).toHaveClass('avatar-btn--authenticated');
    expect(avatarBtn).toHaveAttribute('aria-haspopup', 'dialog');

    const avatarImg = avatarBtn.querySelector('img');
    expect(avatarImg).not.toBeNull();
    fireEvent.error(avatarImg as HTMLImageElement);
    expect(avatarBtn.querySelector('img')).toBeNull();
    expect(avatarBtn).toHaveTextContent('AL');

    fireEvent.click(avatarBtn);

    const popover = await screen.findByRole('dialog', { name: 'Account' });
    const signOutBtn = screen.getByRole('button', { name: /sign out/i });
    await waitFor(() => {
      expect(document.activeElement).toBe(signOutBtn);
    });
    expect(popover).toHaveTextContent('Ada Lovelace');
    expect(popover).toHaveTextContent('ada@example.com');
    expect(popover).toHaveTextContent('Google');
    expect(popover).toHaveTextContent('GitHub');

    // Escape closes popover and restores focus to .avatar-btn
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(
        screen.queryByRole('dialog', { name: 'Account' })
      ).not.toBeInTheDocument();
    });
    expect(document.activeElement).toBe(avatarBtn);

    // Click outside closes popover
    fireEvent.click(avatarBtn);
    await screen.findByRole('dialog', { name: 'Account' });
    fireEvent.mouseDown(document.body);
    await waitFor(() => {
      expect(
        screen.queryByRole('dialog', { name: 'Account' })
      ).not.toBeInTheDocument();
    });

    // Moving focus outside popover closes it
    fireEvent.click(avatarBtn);
    await screen.findByRole('dialog', { name: 'Account' });
    const outsideBtn = screen.getByRole('button', { name: 'Outside target' });
    act(() => {
      outsideBtn.focus();
    });
    await waitFor(() => {
      expect(
        screen.queryByRole('dialog', { name: 'Account' })
      ).not.toBeInTheDocument();
    });
  });

  test('logout keeps focus on failure, guards double-submit, clears stale error on reopen, and signs out on success', async () => {
    let rejectStaleLogout!: (err: Error) => void;
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        createJsonResponse({
          authenticated: true,
          user: {
            id: 'u-99',
            displayName: 'Linus Torvalds',
            avatarUrl: null,
            email: 'linus@example.com',
            providers: ['github'],
          },
          providers: ['github'],
        })
      )
      .mockRejectedValueOnce(new Error('Network offline'))
      .mockImplementationOnce(
        () =>
          new Promise<Response>((_resolve, reject) => {
            rejectStaleLogout = reject;
          })
      )
      .mockResolvedValueOnce(createJsonResponse({ ok: true }, 200));

    renderAuthControl();

    const avatarBtn = await screen.findByRole('button', {
      name: 'Account menu for Linus Torvalds',
    });
    expect(avatarBtn).toHaveTextContent('LT');

    fireEvent.click(avatarBtn);
    const signOutBtn = await screen.findByRole('button', {
      name: /sign out/i,
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(signOutBtn);
    });

    // Network rejection -> inline error shown, popover stays open, focus stays on Sign out button
    fireEvent.click(signOutBtn);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /could not sign out/i
    );
    expect(screen.getByRole('dialog', { name: 'Account' })).toBeInTheDocument();
    expect(document.activeElement).toBe(signOutBtn);

    // Rapid double-click while in flight only fires one POST; closing before rejection does not leak stale error on reopen
    fireEvent.click(signOutBtn);
    fireEvent.click(signOutBtn);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(signOutBtn).toHaveAttribute('aria-disabled', 'true');

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(
        screen.queryByRole('dialog', { name: 'Account' })
      ).not.toBeInTheDocument();
    });

    await act(async () => {
      rejectStaleLogout(new Error('Timed out while closed'));
      await Promise.resolve();
    });
    // Failure while closed surfaces a dismissible toast, and reopening clears the stale error
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /could not sign out/i
    );
    fireEvent.click(avatarBtn);
    const reopenedSignOut = await screen.findByRole('button', {
      name: /sign out/i,
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // Final sign-out succeeds -> transitions back to signed-out state
    fireEvent.click(reopenedSignOut);

    await waitFor(() => {
      expect(
        screen.queryByRole('dialog', { name: 'Account' })
      ).not.toBeInTheDocument();
    });

    const signedOutBtn = await screen.findByRole('button', { name: 'Sign in' });
    expect(signedOutBtn).not.toHaveClass('avatar-btn--authenticated');
    expect(document.activeElement).toBe(signedOutBtn);

    expect(fetchSpy).toHaveBeenLastCalledWith(
      '/api/auth/logout',
      expect.objectContaining({
        method: 'POST',
        credentials: 'same-origin',
      })
    );
  });

  test('displays dismissible error toast for ?auth_error= and preserves other query params', async () => {
    window.history.replaceState(
      null,
      '',
      '/?wheel=custom-wheel&auth_error=access_denied#ready'
    );

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      createJsonResponse({
        authenticated: false,
        user: null,
        providers: ['google'],
      })
    );

    renderAuthControl();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/sign-in was canceled/i);
    expect(window.location.search).toBe('?wheel=custom-wheel');
    expect(window.location.hash).toBe('#ready');

    fireEvent.click(
      screen.getByRole('button', { name: 'Dismiss sign-in error' })
    );
    await waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });
});
