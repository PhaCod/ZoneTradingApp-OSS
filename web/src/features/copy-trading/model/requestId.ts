const REQUEST_ID = /^[A-Za-z0-9._-]{8,60}$/;

/**
 * A fresh idempotency key per submit (Core: 8-60 chars of `[A-Za-z0-9._-]`).
 * Callers create one per user action and never reuse it for a different body;
 * nothing in this feature resends a request automatically.
 */
export function createRequestId(prefix = 'zt'): string {
  const random = new Uint8Array(9);
  crypto.getRandomValues(random);
  const tail = Array.from(random, (value) => value.toString(16).padStart(2, '0')).join(
    '',
  );

  return `${prefix}-${Date.now().toString(36)}-${tail}`.slice(0, 60);
}

export function isValidRequestId(value: string): boolean {
  return REQUEST_ID.test(value);
}
