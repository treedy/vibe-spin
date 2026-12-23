import React from 'react';
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from '@testing-library/react';
import { describe, test, beforeEach, expect } from 'vitest';
import App from './App';

function openPrivacyModal() {
  const privacyLink = screen.getByRole('link', { name: 'Privacy' });
  fireEvent.click(privacyLink);
  return privacyLink;
}

describe('Privacy modal', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test('opens from footer and closes via button and escape with focus restore', async () => {
    render(<App />);

    const privacyLink = openPrivacyModal();
    const dialog = await screen.findByRole('dialog', {
      name: 'Privacy policy',
    });
    expect(dialog).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        /works locally in your browser by default with no account required/i
      )
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    await waitFor(() => {
      expect(
        screen.queryByRole('dialog', { name: 'Privacy policy' })
      ).not.toBeInTheDocument();
    });
    expect(document.activeElement).toBe(privacyLink);

    openPrivacyModal();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(
        screen.queryByRole('dialog', { name: 'Privacy policy' })
      ).not.toBeInTheDocument();
    });
  });

  test('documents local-only mode and optional signed-in mode accurately', async () => {
    render(<App />);

    openPrivacyModal();
    const dialog = await screen.findByRole('dialog', {
      name: 'Privacy policy',
    });

    const localSection = within(dialog).getByRole('region', {
      name: /local-only mode/i,
    });
    expect(localSection).toHaveTextContent(/default · signed out/i);
    expect(within(localSection).getByText(/localStorage/i)).toBeInTheDocument();
    expect(
      within(localSection).getByText(/no server transmission or cookies/i)
    ).toBeInTheDocument();

    const syncedSection = within(dialog).getByRole('region', {
      name: /signed-in mode/i,
    });
    expect(syncedSection).toHaveTextContent(/optional · sync/i);
    expect(
      within(syncedSection).getByText(/oauth\/oidc sign-in providers/i)
    ).toBeInTheDocument();
    expect(
      within(syncedSection).getByText(/Google, GitHub, Apple, or Meta/i)
    ).toBeInTheDocument();
    expect(
      within(syncedSection).getByText(/essential session cookies/i)
    ).toBeInTheDocument();
    expect(within(syncedSection).getByText(/HttpOnly/i)).toBeInTheDocument();
    expect(
      within(syncedSection).getByText(
        /self-hosted PostgreSQL backend for cross-device sync/i
      )
    ).toBeInTheDocument();
    expect(
      within(syncedSection).getByText(
        /existing local spin history on the browser is automatically uploaded/i
      )
    ).toBeInTheDocument();
    expect(
      within(syncedSection).getByText(/offline sync queue/i)
    ).toBeInTheDocument();

    expect(within(dialog).getByText(/google fonts/i)).toBeInTheDocument();
    expect(
      within(dialog).getByText(/contact & account deletion/i)
    ).toBeInTheDocument();

    const issueLink = within(dialog).getByRole('link', {
      name: /open an issue on github/i,
    });
    expect(issueLink).toHaveAttribute(
      'href',
      'https://github.com/treedy/vibe-spin/issues'
    );
  });

  test('traps focus and closes on backdrop click', async () => {
    const { container } = render(<App />);

    openPrivacyModal();
    await screen.findByRole('dialog', { name: 'Privacy policy' });

    const closeIconButton = screen.getByRole('button', {
      name: 'Close privacy policy',
    });
    const closeButton = screen.getByRole('button', { name: 'Close' });
    expect(document.activeElement).toBe(closeIconButton);

    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(closeButton);

    fireEvent.click(
      container.querySelector('.app-modal-backdrop') as HTMLElement
    );
    await waitFor(() => {
      expect(
        screen.queryByRole('dialog', { name: 'Privacy policy' })
      ).not.toBeInTheDocument();
    });
  });
});
