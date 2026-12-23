import type { BridgeInput } from './api.ts';
import type { Mt5Value } from './instances.ts';

/** Text of an MT5 file: presets and templates are usually UTF-16 with a BOM. */
export function decodeMt5Text(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  if (bytes.length > 1 && bytes[1] === 0) {
    return new TextDecoder('utf-16le').decode(bytes);
  }

  return new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
}

/** `name=value` lines of a .set preset (optimisation ranges after `||` ignored). */
export function parseSetFile(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) {
      continue;
    }
    const split = line.indexOf('=');
    if (split <= 0) {
      continue;
    }
    values[line.slice(0, split).trim()] = line.slice(split + 1).split('||')[0]!;
  }

  return values;
}

/** MQL colour (0x00BBGGRR) as #rrggbb; clrNONE and invalid values are null. */
export function bgrToHex(value: number | string | null | undefined): string | null {
  const number = typeof value === 'string' ? Number(value.trim()) : value;
  if (
    typeof number !== 'number' ||
    !Number.isInteger(number) ||
    number < 0 ||
    number >= 0xffffffff
  ) {
    return null;
  }
  const hex = (shift: number) => ((number >> shift) & 0xff).toString(16).padStart(2, '0');

  return `#${hex(0)}${hex(8)}${hex(16)}`;
}

/** The typed value of one input as the settings editor shows it. */
export function typedValue(input: BridgeInput, raw: Mt5Value | undefined): Mt5Value {
  const value = raw ?? input.value;
  if (input.kind === 'bool') {
    return typeof value === 'boolean' ? value : String(value).toLowerCase() === 'true';
  }
  if (input.kind === 'color') {
    return typeof value === 'string' && value.startsWith('#')
      ? value
      : (bgrToHex(typeof value === 'boolean' ? null : value) ?? '#000000');
  }
  if (input.kind === 'number') {
    const number = typeof value === 'number' ? value : Number(value);

    return Number.isFinite(number) ? number : Number(input.value) || 0;
  }

  return String(value);
}

/**
 * Preset values for the indicator's inputs (by name). Without known inputs the
 * raw strings are kept; Core applies only names the indicator declares.
 */
export function presetValues(
  preset: Record<string, string>,
  inputs: readonly BridgeInput[] | null,
): Record<string, Mt5Value> {
  if (!inputs?.length) {
    return { ...preset };
  }
  const result: Record<string, Mt5Value> = {};
  for (const input of inputs) {
    if (input.kind !== 'group' && input.name in preset) {
      result[input.name] = typedValue(input, preset[input.name]);
    }
  }

  return result;
}
