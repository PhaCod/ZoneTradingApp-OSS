import { apiErrorMessage } from './errorMessage.ts';
export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly retryAfterSeconds?: number;
  /** Structured `detail` object of a Core error, when it sent one. */
  readonly detail?: Readonly<Record<string, unknown>>;
  constructor(
    status: number,
    message: string,
    options?: {
      code?: string;
      retryAfterSeconds?: number;
      detail?: Readonly<Record<string, unknown>>;
    },
  ) {
    super(message);
    this.status = status;
    this.name = 'ApiError';
    this.code = options?.code;
    this.retryAfterSeconds = options?.retryAfterSeconds;
    this.detail = options?.detail;
  }
}

export async function requestJson<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options.headers },
  });
  const value: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const detail =
      value && typeof value === 'object' && 'detail' in value ? value.detail : null;
    const structured = detail && typeof detail === 'object' ? detail : null;
    throw new ApiError(
      response.status,
      apiErrorMessage(value, `Request failed (${response.status})`),
      {
        code:
          structured && 'code' in structured && typeof structured.code === 'string'
            ? structured.code
            : undefined,
        retryAfterSeconds:
          structured &&
          'retryAfterSeconds' in structured &&
          typeof structured.retryAfterSeconds === 'number'
            ? structured.retryAfterSeconds
            : undefined,
        detail:
          structured && !Array.isArray(structured)
            ? (structured as Record<string, unknown>)
            : undefined,
      },
    );
  }

  return value as T;
}
