import { storage as localStorage } from '../../../terminal-storage.ts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authApi } from '../../../../src/features/terminal/services/api/auth.ts';

describe('account preference API', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('access_token', 'test-token');
  });

  it('excludes device-local order label margin when loading and saving preferences', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            orderLevelLabelMarginLeft: '90',
            colorCurrentPriceLine: '#ff0000',
            currentPriceLabelPaddingLeft: '20',
            accentColor: '#00aa88',
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            orderLevelLabelMarginLeft: '90',
            colorCurrentPriceLine: '#ff0000',
            currentPriceLabelPaddingLeft: '20',
            accentColor: '#123456',
          }),
          { status: 200 },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    await expect(authApi.getPreferences()).resolves.toEqual({ accentColor: '#00aa88' });
    await authApi.savePreferences({
      orderLevelLabelMarginLeft: '23',
      colorCurrentPriceLine: '#123456',
      currentPriceLabelPaddingRight: '7',
      accentColor: '#123456',
    });

    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      accentColor: '#123456',
    });
  });
});
