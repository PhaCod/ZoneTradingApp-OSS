import { ApiError, requestJson } from '../../../shared/api/http.ts';

export const CHAT_TIMEOUT_MS = 95_000;
export const MODEL_LIST_TIMEOUT_MS = 50_000;

/** Bound one attempt, including gateways that return HTML rather than JSON. */
export async function assistantRequest<T>(
  path: string,
  options: RequestInit,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  let expired = false;
  const cancel = () => controller.abort();
  if (signal.aborted) {
    cancel();
  }
  signal.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => {
    expired = true;
    controller.abort();
  }, timeoutMs);
  try {
    return await requestJson<T>(path, { ...options, signal: controller.signal });
  } catch (cause) {
    if (signal.aborted) {
      throw cause;
    }
    if (
      expired ||
      (cause instanceof ApiError && [408, 504, 524].includes(cause.status))
    ) {
      throw new ApiError(
        504,
        'The AI request timed out before a response was received.',
        {
          code:
            path === '/assistant/models'
              ? 'assistant_models_timeout'
              : 'assistant_timeout',
        },
      );
    }
    throw cause;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}
