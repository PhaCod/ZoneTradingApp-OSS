import { afterEach, expect, it, vi } from 'vitest';
import { askTradingAssistant } from '../../../src/features/chart-assistant/model/trading-api.ts';

afterEach(() => vi.unstubAllGlobals());

it('normalizes malformed SSE events without exposing raw JSON parsing errors', async () => {
  for (const event of ['not-json', 'null']) {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(`data: ${event}\n\n`, {
          headers: { 'Content-Type': 'text/event-stream' },
        }),
      ),
    );
    await expect(
      askTradingAssistant(
        [{ role: 'user', content: 'hello' }],
        {},
        new AbortController().signal,
        vi.fn(),
      ),
    ).rejects.toMatchObject({ status: 502, code: 'trading_ai_invalid_response' });
  }
});
