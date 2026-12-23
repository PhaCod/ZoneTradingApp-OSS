import type { JsonObject } from '../../../shared/types/json.ts';

/** Rewrite only the first argument of a named input call, respecting nested calls/strings. */
export function withPineDefaults(source: string, values: JsonObject): string {
  return source
    .split('\n')
    .map((line) => {
      const match = /\b([A-Za-z_]\w*)\s*=\s*input(?:\.\w+)?\(/.exec(line);
      if (!match || !(match[1]! in values)) {
        return line;
      }
      const value = values[match[1]!];
      if (!['string', 'boolean', 'number'].includes(typeof value)) {
        return line;
      }
      const start = match.index + match[0].length;
      let depth = 0;
      let quote = '';
      let end = start;
      for (; end < line.length; end++) {
        const char = line[end]!;
        if (quote) {
          if (char === '\\') {
            end++;
          } else if (char === quote) {
            quote = '';
          }
        } else if (char === '"' || char === "'") {
          quote = char;
        } else if ('(['.includes(char)) {
          depth++;
        } else if ((char === ')' && depth === 0) || (char === ',' && depth === 0)) {
          break;
        } else if (')]'.includes(char)) {
          depth--;
        }
      }
      const literal =
        typeof value === 'string' && /^#[\da-f]{6,8}$/i.test(value)
          ? value
          : JSON.stringify(value);

      return line.slice(0, start) + literal + line.slice(end);
    })
    .join('\n');
}
