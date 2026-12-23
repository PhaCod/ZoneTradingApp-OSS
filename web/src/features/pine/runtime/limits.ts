export const PINE_SOURCE_LIMIT = 200_000;
export const PINE_BAR_LIMIT = 50_000;
export const PINE_TIMEOUT_MS = 10_000;
export const PINE_DATASET_LIMIT = 24;
/** Bars a Zone AI validation run executes: enough for warmups, bounded for latency. */
export const PINE_VALIDATE_BARS = 3_000;

const FORBIDDEN = new Set(['__proto__', 'prototype', 'constructor']);

/** Reject prototype paths before the interpreter touches its JS-backed registries. */
export function validatePineAst(value: unknown, depth = 0): void {
  if (depth > 300) {
    throw new Error('Script nesting exceeds the Pine limit.');
  }
  if (!value || typeof value !== 'object') {
    return;
  }
  const node = value as Record<string, unknown>;
  if (
    (typeof node.name === 'string' && FORBIDDEN.has(node.name)) ||
    (typeof node.property === 'string' && FORBIDDEN.has(node.property))
  ) {
    throw new Error('Prototype access is not available in Pine scripts.');
  }
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) {
      child.forEach((entry) => validatePineAst(entry, depth + 1));
    } else if (child && typeof child === 'object') {
      validatePineAst(child, depth + 1);
    }
  }
}
