import { assistantRequest, CHAT_TIMEOUT_MS, MODEL_LIST_TIMEOUT_MS } from './request.ts';
import { sessionStore } from '../../auth/session.ts';
import type { ChatMessage, Connection, Provider } from './types.ts';
import type { ModelList } from './models.ts';

function headers(): Record<string, string> {
  const token = sessionStore.getSnapshot()?.accessToken;

  return token ? { Authorization: `Bearer ${token}` } : {};
}

export async function askAssistant(
  provider: Provider,
  connection: Connection,
  messages: ChatMessage[],
  context: unknown,
  signal: AbortSignal,
) {
  return assistantRequest<{ text: string }>(
    '/assistant/chat',
    {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ provider, ...connection, messages, context }),
    },
    signal,
    CHAT_TIMEOUT_MS,
  );
}
export async function listModels(
  provider: Provider,
  apiKey: string,
  signal: AbortSignal,
  cursor?: string,
) {
  return assistantRequest<ModelList>(
    '/assistant/models',
    {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ provider, apiKey, ...(cursor ? { cursor } : {}) }),
    },
    signal,
    MODEL_LIST_TIMEOUT_MS,
  );
}
