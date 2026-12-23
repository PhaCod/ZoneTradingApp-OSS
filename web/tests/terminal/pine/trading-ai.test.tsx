import { afterEach, expect, it, vi } from 'vitest';
import { act, render, renderHook, screen } from '@testing-library/react';
import {
  askTradingAssistant,
  partialMessage,
} from '../../../src/features/chart-assistant/model/trading-api.ts';
import {
  conversationMessages,
  useConversation,
} from '../../../src/features/chart-assistant/model/conversations.ts';
import { AssistantMessage } from '../../../src/features/chart-assistant/components/assistant-message/AssistantMessage.tsx';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const source = {
  id: 'fvg',
  title: 'Fair Value Gap',
  school: 'ICT',
  url: 'https://github.com/MobiusQuant/OpenMobius-skill/blob/pinned/knowledge_base/concepts/fvg.json',
};
const answer = JSON.stringify({
  message: '**FVG** explanation [1]',
  pine: null,
  drawings: [],
});
const question = [{ role: 'user' as const, content: 'Explain FVG' }];

function streamResponse(events: unknown[]) {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');

  return new Response(
    new ReadableStream({
      start(controller) {
        const bytes = new TextEncoder().encode(body);
        // Split inside JSON escapes and SSE frames, as a real network stream can.
        for (let index = 0; index < bytes.length; index += 7) {
          controller.enqueue(bytes.slice(index, index + 7));
        }
        controller.close();
      },
    }),
    { headers: { 'Content-Type': 'text/event-stream' } },
  );
}

it('streams safe message text and keeps sources while sending no provider credentials', async () => {
  const fetchMock = vi.fn().mockResolvedValue(
    streamResponse([
      { type: 'context', sources: [source, { ...source, url: 'javascript:alert(1)' }] },
      { type: 'delta', text: answer.slice(0, 27) },
      { type: 'delta', text: answer.slice(27) },
      { type: 'done', text: answer },
    ]),
  );
  vi.stubGlobal('fetch', fetchMock);
  const progress = vi.fn();
  const result = await askTradingAssistant(
    question,
    { symbol: 'XAUUSD' },
    new AbortController().signal,
    progress,
  );
  expect(result).toEqual({ text: answer, sources: [source] });
  expect(progress).toHaveBeenLastCalledWith('**FVG** explanation [1]', [source]);
  const payload = JSON.parse(fetchMock.mock.calls[0]![1].body);
  expect(Object.keys(payload).sort()).toEqual(['context', 'messages']);
  expect(payload.messages).toEqual(question);
});

it('parses incomplete JSON message escapes without leaking drawing/code payloads', () => {
  expect(partialMessage('{"message":"Hello\\nworld\\u96')).toBe('Hello\nworld');
  expect(partialMessage('{"message":"Hello\\nworld\\u96ea","drawings":[')).toBe(
    'Hello\nworld雪',
  );
  expect(partialMessage('{"pine":{"source":"indicator()"}')).toBe('');
});

it('keeps 429 metadata and rejects an incomplete or invalid stream', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      streamResponse([
        {
          type: 'error',
          status: 429,
          code: 'provider_rate_limit',
          retryAfterSeconds: 30,
        },
      ]),
    ),
  );
  await expect(
    askTradingAssistant(question, {}, new AbortController().signal, vi.fn()),
  ).rejects.toMatchObject({
    status: 429,
    code: 'provider_rate_limit',
    retryAfterSeconds: 30,
  });
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(streamResponse([{ type: 'delta', text: 'partial' }])),
  );
  await expect(
    askTradingAssistant(question, {}, new AbortController().signal, vi.fn()),
  ).rejects.toMatchObject({ code: 'trading_ai_invalid_response' });
});

it('distinguishes user cancellation from gateway timeouts and makes no retry', async () => {
  const fetchMock = vi.fn(
    (_url: string, options: RequestInit) =>
      new Promise((_resolve, reject) => {
        options.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        );
      }),
  );
  vi.stubGlobal('fetch', fetchMock);
  const abort = new AbortController();
  const result = expect(
    askTradingAssistant(question, {}, abort.signal, vi.fn()),
  ).rejects.toMatchObject({ name: 'AbortError' });
  abort.abort();
  await result;
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('localizes an HTML Cloudflare timeout', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(new Response('<html>Timeout</html>', { status: 524 })),
  );
  await expect(
    askTradingAssistant(question, {}, new AbortController().signal, vi.fn()),
  ).rejects.toMatchObject({ code: 'assistant_timeout' });
});

it('preserves independent tab conversations and archives across remounts', () => {
  const identity = crypto.randomUUID();
  const trading = renderHook(() => useConversation(identity + ':trading'));
  const personal = renderHook(() => useConversation(identity + ':personal'));
  act(() =>
    trading.result.current.setTurns([
      {
        id: 'one',
        prompt: 'ICT question',
        scope: 'scope',
        before: [],
        proposal: { message: 'ICT answer', drawings: [] },
      },
    ]),
  );
  expect(personal.result.current.turns).toHaveLength(0);
  act(() => trading.result.current.startNew());
  expect(trading.result.current.turns).toHaveLength(0);
  expect(trading.result.current.archives).toHaveLength(1);
  const archive = trading.result.current.archives[0]!;
  act(() => trading.result.current.openArchive(archive.id));
  trading.unmount();
  const reopened = renderHook(() => useConversation(identity + ':trading'));
  expect(reopened.result.current.turns[0]!.proposal?.message).toBe('ICT answer');
  expect(personal.result.current.turns).toHaveLength(0);
});

it('keeps failed user turns in model history without forwarding provider errors', () => {
  const messages = conversationMessages(
    [
      {
        id: 'failed',
        prompt: 'Where is the invalidation?',
        scope: 'scope',
        before: [],
        error: 'provider detail that should not enter the next request',
      },
    ],
    3,
    'The previous request did not complete.',
  );
  expect(messages).toEqual([
    { role: 'user', content: 'Where is the invalidation?' },
    {
      role: 'assistant',
      content: JSON.stringify({
        message: 'The previous request did not complete.',
        pine: null,
        drawings: [],
      }),
    },
  ]);
  expect(JSON.stringify(messages)).not.toContain('provider detail');
});

it('renders readable markdown without raw HTML or remote tracking images', () => {
  const view = render(
    <AssistantMessage
      text={
        '**Evidence**\n\n- Snapshot only\n\n<script>bad()</script>\n\n![tracking](https://example.com/track.png)'
      }
    />,
  );
  expect(screen.getByText('Evidence').tagName).toBe('STRONG');
  expect(screen.getByRole('list')).toHaveTextContent('Snapshot only');
  expect(view.container.querySelector('script')).toBeNull();
  expect(view.container.querySelector('img')).toBeNull();
});
