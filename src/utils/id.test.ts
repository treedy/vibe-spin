import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateId } from './id';

const UUID_V4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('generateId', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('uses crypto.randomUUID when available', () => {
    const randomUUID = vi.fn(() => '11111111-1111-4111-8111-111111111111');
    vi.stubGlobal('crypto', { randomUUID });

    expect(generateId()).toBe('11111111-1111-4111-8111-111111111111');
    expect(randomUUID).toHaveBeenCalledTimes(1);
  });

  it('falls back to crypto.getRandomValues when crypto.randomUUID is undefined', () => {
    const getRandomValues = vi.fn((arr: Uint8Array) => {
      for (let i = 0; i < arr.length; i++) {
        arr[i] = i;
      }
      return arr;
    });
    vi.stubGlobal('crypto', { randomUUID: undefined, getRandomValues });

    const id = generateId();
    expect(id).toMatch(UUID_V4_REGEX);
    expect(id).toBe('00010203-0405-4607-8809-0a0b0c0d0e0f');
    expect(getRandomValues).toHaveBeenCalledTimes(1);
  });

  it('falls back to Math.random when crypto is unavailable', () => {
    vi.stubGlobal('crypto', undefined);
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.5);

    const id = generateId();
    expect(id).toMatch(UUID_V4_REGEX);
    expect(randomSpy).toHaveBeenCalledTimes(16);
  });

  it('falls back to Math.random when crypto exists without randomUUID or getRandomValues', () => {
    vi.stubGlobal('crypto', {});

    const id = generateId();
    expect(id).toMatch(UUID_V4_REGEX);
  });
});
