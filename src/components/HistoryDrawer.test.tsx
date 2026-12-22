import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, test, expect, vi } from 'vitest';
import { HistoryDrawer } from './HistoryDrawer';
import type { SpinEntry } from '../hooks/useSpinHistory';

const noop = () => {};

const makeEntry = (overrides: Partial<SpinEntry> = {}): SpinEntry => ({
  id: '1',
  wheelName: 'Lunch Wheel',
  label: 'Pizza',
  color: '#ff0000',
  ts: Date.now(),
  ...overrides,
});

describe('HistoryDrawer', () => {
  test('renders wheel name with preserved capitalization', () => {
    const entry = makeEntry({ wheelName: 'Lunch Wheel' });
    render(
      <HistoryDrawer
        isOpen
        history={[entry]}
        onClose={noop}
        onClearHistory={noop}
      />
    );
    expect(screen.getByText('Lunch Wheel')).toBeInTheDocument();
  });

  test('renders mixed-case wheel name without forced uppercase', () => {
    const entry = makeEntry({ wheelName: 'MyWheel' });
    render(
      <HistoryDrawer
        isOpen
        history={[entry]}
        onClose={noop}
        onClearHistory={noop}
      />
    );
    const el = screen.getByText('MyWheel');
    expect(el).toBeInTheDocument();
    expect(el).not.toHaveStyle({ textTransform: 'uppercase' });
  });

  test('renders all-caps wheel name as stored', () => {
    const entry = makeEntry({ wheelName: 'ALL CAPS' });
    render(
      <HistoryDrawer
        isOpen
        history={[entry]}
        onClose={noop}
        onClearHistory={noop}
      />
    );
    expect(screen.getByText('ALL CAPS')).toBeInTheDocument();
  });

  test('renders spin label as stored', () => {
    const entry = makeEntry({ label: 'Deep Ocean' });
    render(
      <HistoryDrawer
        isOpen
        history={[entry]}
        onClose={noop}
        onClearHistory={noop}
      />
    );
    expect(screen.getByText('Deep Ocean')).toBeInTheDocument();
  });

  test('renders sync status badges across local, syncing, synced, offline, and error states', () => {
    const entry = makeEntry();
    const { rerender } = render(
      <HistoryDrawer
        isOpen
        history={[entry]}
        onClose={noop}
        onClearHistory={noop}
        syncStatus="local"
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent('Local only');

    rerender(
      <HistoryDrawer
        isOpen
        history={[entry]}
        onClose={noop}
        onClearHistory={noop}
        syncStatus="syncing"
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent('Syncing…');

    rerender(
      <HistoryDrawer
        isOpen
        history={[entry]}
        onClose={noop}
        onClearHistory={noop}
        syncStatus="synced"
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent('Synced');

    const onRetry = vi.fn();
    rerender(
      <HistoryDrawer
        isOpen
        history={[entry]}
        onClose={noop}
        onClearHistory={noop}
        syncStatus="offline"
        pendingCount={3}
        onRetrySync={onRetry}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent('Offline · 3 pending');
    fireEvent.click(
      screen.getByRole('button', { name: 'Retry syncing spin history' })
    );
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(
      <HistoryDrawer
        isOpen
        history={[entry]}
        onClose={noop}
        onClearHistory={noop}
        syncStatus="error"
        pendingCount={1}
        onRetrySync={onRetry}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'Sync paused · 1 pending'
    );
  });

  test('shows syncing placeholder only during initial hydration, not during background syncs after clearing', () => {
    const { rerender } = render(
      <HistoryDrawer
        isOpen
        history={[]}
        onClose={noop}
        onClearHistory={noop}
        syncStatus="syncing"
        isInitialSync
      />
    );
    expect(screen.getByText('Syncing your spin history…')).toBeInTheDocument();
    expect(
      screen.queryByText('No spins yet. Give the wheel a spin!')
    ).not.toBeInTheDocument();

    rerender(
      <HistoryDrawer
        isOpen
        history={[]}
        onClose={noop}
        onClearHistory={noop}
        syncStatus="syncing"
        isInitialSync={false}
      />
    );
    expect(
      screen.getByText('No spins yet. Give the wheel a spin!')
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Syncing your spin history…')
    ).not.toBeInTheDocument();
  });

  test('calls onDeleteEntry with the entry id when deleting a single spin', () => {
    const onDeleteEntry = vi.fn();
    const entry = makeEntry({ id: 'entry-42', label: 'Ramen' });
    render(
      <HistoryDrawer
        isOpen
        history={[entry]}
        onClose={noop}
        onClearHistory={noop}
        onDeleteEntry={onDeleteEntry}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Delete Ramen spin' }));
    expect(onDeleteEntry).toHaveBeenCalledWith('entry-42');
  });
});
