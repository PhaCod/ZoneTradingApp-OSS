const VALIDATION_MESSAGE =
  'The request could not be validated. Check the supplied values and try again.';

/** Read only human messages, never validation inputs, arbitrary objects or debug bodies. */
export function apiErrorMessage(value: unknown, fallback = 'Request failed'): string {
  const read = (item: unknown, depth: number): string | undefined => {
    if (depth > 4) {
      return;
    }
    if (typeof item === 'string') {
      const message = item.trim();
      if (
        message &&
        message.length <= 300 &&
        !/\[object Object\]|<[^>]+>|Traceback|\bat \S+\s*\(|Bearer\s|sk-[\w-]{12,}|AIza[\w-]{12,}|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b[A-Z]:[\\/]|(?:api[_ -]?key|password|access[_ -]?token)\s*[:=]/i.test(
          message,
        )
      ) {
        return message;
      }

      return;
    }
    if (Array.isArray(item)) {
      return item.length &&
        item.every(
          (entry) =>
            entry &&
            typeof entry === 'object' &&
            Array.isArray(entry.loc) &&
            typeof entry.type === 'string',
        )
        ? VALIDATION_MESSAGE
        : undefined;
    }
    if (item && typeof item === 'object') {
      const payload = item as Record<string, unknown>;

      return (
        read(payload.detail, depth + 1) ??
        read(payload.error, depth + 1) ??
        read(payload.message, depth + 1)
      );
    }
  };

  return read(value, 0) ?? fallback;
}
