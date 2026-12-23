import { afterEach, describe, expect, it, vi } from 'vitest';
import { createUuid } from '../../../src/features/terminal/lib/createUuid.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createUuid', () => {
  it('uses the native UUID API when available', () => {
    vi.stubGlobal('crypto', {
      randomUUID: () => 'native-uuid',
      getRandomValues: vi.fn(),
    });

    expect(createUuid()).toBe('native-uuid');
  });

  it('creates an RFC 4122 UUID when randomUUID is unavailable', () => {
    vi.stubGlobal('crypto', {
      getRandomValues: (bytes: Uint8Array) => {
        bytes.fill(0);

        return bytes;
      },
    });

    expect(createUuid()).toBe('00000000-0000-4000-8000-000000000000');
  });
});
