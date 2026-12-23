import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, test, beforeEach, afterEach, expect, vi } from 'vitest';
import App from './App';

function createJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('App auth integration', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState(null, '', '/');
  });

  test('wires .avatar-btn in App for signed-out sign-in modal without blocking wheel usage', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      createJsonResponse({
        authenticated: false,
        user: null,
        providers: ['google', 'github', 'apple', 'meta'],
      })
    );

    render(<App />);

    expect(
      screen.getByRole('button', { name: 'Spin the Wheel' })
    ).toBeEnabled();

    const avatarBtn = await screen.findByRole('button', { name: 'Sign in' });
    fireEvent.click(avatarBtn);

    expect(
      await screen.findByRole('dialog', { name: 'Sign in' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /continue with google/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /continue with meta/i })
    ).toBeInTheDocument();
  });

  test('renders signed-in user in App .avatar-btn and supports signing out', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/auth/me') {
        return createJsonResponse({
          authenticated: true,
          user: {
            id: 'u-1',
            displayName: 'Grace Hopper',
            avatarUrl: null,
            email: 'grace@example.com',
            providers: ['github'],
          },
          providers: ['google', 'github'],
        });
      }
      if (url.startsWith('/api/history')) {
        return createJsonResponse({
          entries: [],
          total: 0,
          limit: 200,
          offset: 0,
          hasMore: false,
        });
      }
      if (url === '/api/auth/logout') {
        return createJsonResponse({ ok: true }, 200);
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    render(<App />);

    const avatarBtn = await screen.findByRole('button', {
      name: 'Account menu for Grace Hopper',
    });
    expect(avatarBtn).toHaveClass('avatar-btn--authenticated');
    expect(avatarBtn).toHaveTextContent('GH');

    fireEvent.click(avatarBtn);
    const signOutBtn = await screen.findByRole('button', {
      name: /sign out/i,
    });
    fireEvent.click(signOutBtn);

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Sign in' })
      ).toBeInTheDocument();
    });
  });

  test('remains functional when auth backend is unreachable and preserves ?wheel= while scrubbing ?auth_error=', async () => {
    window.history.replaceState(
      null,
      '',
      '/?wheel=keepme&auth_error=invalid_auth_state'
    );

    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(
      new Error('Connection refused')
    );

    render(<App />);

    expect(
      screen.getByRole('button', { name: 'Spin the Wheel' })
    ).toBeEnabled();
    expect(await screen.findByRole('alert')).toHaveTextContent(/expired/i);
    expect(window.location.search).toBe('?wheel=keepme');
  });
});
