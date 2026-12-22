import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import App from './App';

describe('Non-secure HTTP context compatibility', () => {
  const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(
    navigator,
    'clipboard'
  );
  const originalExecCommandDescriptor = Object.getOwnPropertyDescriptor(
    document,
    'execCommand'
  );

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();

    if (originalClipboardDescriptor) {
      Object.defineProperty(
        navigator,
        'clipboard',
        originalClipboardDescriptor
      );
    } else {
      delete (navigator as { clipboard?: unknown }).clipboard;
    }

    if (originalExecCommandDescriptor) {
      Object.defineProperty(
        document,
        'execCommand',
        originalExecCommandDescriptor
      );
    } else {
      delete (document as { execCommand?: unknown }).execCommand;
    }
  });

  test('renders App and creates wheels without crypto.randomUUID', () => {
    let callCount = 0;
    const getRandomValues = vi.fn((arr: Uint8Array) => {
      callCount += 1;
      for (let i = 0; i < arr.length; i++) {
        arr[i] = (callCount * 31 + i * 17 + 3) & 0xff;
      }
      return arr;
    });
    vi.stubGlobal('crypto', { randomUUID: undefined, getRandomValues });

    render(<App />);

    expect(
      screen.getByRole('button', { name: 'Spin the Wheel' })
    ).toBeInTheDocument();
    expect(screen.getByText('My Wheel')).toBeInTheDocument();
    expect(getRandomValues).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'New Wheel' }));
    expect(screen.getByText('My Wheel 2')).toBeInTheDocument();
  });

  test('uses execCommand fallback when navigator.clipboard is undefined', () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
    });

    let copiedText = '';
    const execCommand = vi.fn((command: string) => {
      const textarea = document.querySelector('textarea');
      copiedText = textarea?.value ?? '';
      return command === 'copy';
    });
    Object.defineProperty(document, 'execCommand', {
      value: execCommand,
      configurable: true,
      writable: true,
    });

    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: /share/i }));

    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(copiedText).toContain('?wheel=');
    expect(document.querySelector('textarea')).toBeNull();
    expect(screen.getByText('Copied!')).toBeInTheDocument();
  });

  test('falls back to execCommand when navigator.clipboard.writeText rejects', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('Not allowed'));
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', {
      value: execCommand,
      configurable: true,
      writable: true,
    });

    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: /share/i }));

    await waitFor(() => {
      expect(execCommand).toHaveBeenCalledWith('copy');
    });
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('?wheel='));
    expect(document.querySelector('textarea')).toBeNull();
    expect(screen.getByText('Copied!')).toBeInTheDocument();
  });

  test('uses navigator.clipboard.writeText when available', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: /share/i }));

    await waitFor(() => {
      expect(screen.getByText('Copied!')).toBeInTheDocument();
    });
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('?wheel='));
  });

  test('does not throw when neither navigator.clipboard nor document.execCommand is available', () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
    });
    Object.defineProperty(document, 'execCommand', {
      value: undefined,
      configurable: true,
      writable: true,
    });

    render(<App />);

    expect(() => {
      fireEvent.click(screen.getByRole('button', { name: /share/i }));
    }).not.toThrow();
    expect(document.querySelector('textarea')).toBeNull();
    expect(screen.getByText('Copied!')).toBeInTheDocument();
  });
});
