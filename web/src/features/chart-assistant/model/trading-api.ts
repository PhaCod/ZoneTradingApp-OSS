import { ApiError, requestJson } from '../../../shared/api/http.ts';
import { sessionStore } from '../../auth/session.ts';
import type { ChatMessage } from './types.ts';

export type KnowledgeSource = { id: string; title: string; school: string; url: string };
export type TradingStatus = {
  configured: boolean;
  model: string;
  retrieval: string;
  revision: string;
  modelSelection?: 'auto' | 'override';
};

function headers(): Record<string, string> {
  const token = sessionStore.getSnapshot()?.accessToken;

  return token ? { Authorization: `Bearer ${token}` } : {};
}

/**
 * Cloudflare quick tunnels do not support SSE, so Core returns the same event
 * body at once (`X-ZoneTrading-Stream: buffered`). Core already detects the
 * tunnel Host; the header makes the request explicit for proxied origins.
 */
export function streamModeHeaders(
  hostname: string = globalThis.location?.hostname ?? '',
): Record<string, string> {
  return hostname.toLowerCase().endsWith('.trycloudflare.com')
    ? { 'X-ZoneTrading-Stream': 'buffered' }
    : {};
}

export function tradingStatus(signal: AbortSignal) {
  return requestJson<TradingStatus>('/trading-ai/status', { headers: headers(), signal });
}

export function partialMessage(text: string) {
  const match = /(?<!\\)"message"\s*:\s*"/.exec(text);
  if (!match) {
    return '';
  }
  let fragment = '';
  let escaped = false;
  for (const character of text.slice(match.index + match[0].length)) {
    if (!escaped && character === '"') {
      break;
    }
    fragment += character;
    if (escaped) {
      escaped = false;
    } else if (character === '\\') {
      escaped = true;
    }
  }
  if (escaped) {
    fragment = fragment.slice(0, -1);
  }
  // A Unicode escape may arrive in separate SSE chunks.
  fragment = fragment.replace(/\\u[\da-fA-F]{0,3}$/, '');
  try {
    return JSON.parse(`"${fragment}"`) as string;
  } catch {
    return '';
  }
}

export async function askTradingAssistant(
  messages: ChatMessage[],
  context: unknown,
  signal: AbortSignal,
  onProgress: (message: string, sources: KnowledgeSource[]) => void,
) {
  const abort = new AbortController();
  const cancel = () => abort.abort();
  signal.addEventListener('abort', cancel, { once: true });
  if (signal.aborted) {
    cancel();
  }
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    abort.abort();
  }, 85_000);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await fetch('/api/trading-ai/chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...streamModeHeaders(),
        ...headers(),
      },
      body: JSON.stringify({ messages, context }),
      signal: abort.signal,
    });
    if (!response.ok) {
      const value = await response.json().catch(() => null);
      const detail = value?.detail;
      throw new ApiError(
        response.status,
        typeof detail === 'string'
          ? detail
          : detail?.message || 'Trading AI request failed',
        { code: detail?.code, retryAfterSeconds: detail?.retryAfterSeconds },
      );
    }
    if (
      !response.body ||
      !response.headers.get('content-type')?.includes('text/event-stream')
    ) {
      throw new ApiError(502, 'Invalid trading AI stream', {
        code: 'trading_ai_invalid_response',
      });
    }
    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let text = '';
    let sources: KnowledgeSource[] = [];
    while (!signal.aborted) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      buffer += decoder.decode(chunk.value, { stream: true });
      if (buffer.length > 300_000) {
        throw new Error('Trading AI stream is too large');
      }
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line.startsWith('data:')) {
          continue;
        }
        let event;
        try {
          event = JSON.parse(line.slice(5));
          if (!event || typeof event !== 'object') {
            throw new Error('Invalid event');
          }
        } catch {
          throw new ApiError(502, 'Invalid trading AI stream', {
            code: 'trading_ai_invalid_response',
          });
        }
        if (event.type === 'error') {
          throw new ApiError(event.status || 502, event.message || 'Trading AI failed', {
            code: event.code,
            retryAfterSeconds: event.retryAfterSeconds,
          });
        }
        if (event.type === 'context' && Array.isArray(event.sources)) {
          sources = event.sources
            .slice(0, 6)
            .filter(
              (source: KnowledgeSource) =>
                source &&
                typeof source.id === 'string' &&
                typeof source.title === 'string' &&
                source.url?.startsWith(
                  'https://github.com/MobiusQuant/OpenMobius-skill/',
                ),
            );
        }
        if (event.type === 'delta' && typeof event.text === 'string') {
          text += event.text;
          if (text.length > 220_000) {
            throw new Error('Trading AI response is too large');
          }
          onProgress(partialMessage(text), sources);
        }
        if (event.type === 'done' && typeof event.text === 'string') {
          return {
            text: event.text,
            sources,
            ...(typeof event.model === 'string' && /^[\w./:-]{1,160}$/.test(event.model)
              ? { model: event.model as string }
              : {}),
            ...(Number.isSafeInteger(event.rejectedDrawings) && event.rejectedDrawings > 0
              ? { rejectedDrawings: event.rejectedDrawings as number }
              : {}),
          };
        }
      }
    }
    throw new ApiError(502, 'Trading AI stream ended early', {
      code: 'trading_ai_invalid_response',
    });
  } catch (cause) {
    if (
      !signal.aborted &&
      (expired || (cause instanceof ApiError && [408, 504, 524].includes(cause.status)))
    ) {
      throw new ApiError(504, 'Trading AI timed out', { code: 'assistant_timeout' });
    }
    throw cause;
  } finally {
    await reader?.cancel().catch(() => {});
    reader?.releaseLock();
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}
