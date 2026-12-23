// ZoneTrading Pine compiler: trusted native functions registered by the application.
//
// The registry is a static allowlist filled by project modules at import time, never by
// a document. A native receives plain Pine values and the read-only bar context, and
// returns plain data (numbers, strings, booleans, arrays and records), converted here
// to Pine arrays/objects. No broker, storage or network object is ever reachable.
import type { Bars, RunMeta } from './runtime/core.ts';
import { NA, PineArray, PineObject, type PineValue } from './runtime/values.ts';

/** Read-only view of the executing bar handed to a native function. */
export interface NativeContext {
  bars: Bars;
  bar: number;
  meta: RunMeta;
  /** False on a still-forming realtime bar. */
  confirmed: boolean;
  /** Stable per call site, for caches that must not leak across scripts or sites. */
  site: object;
}

export type NativeData =
  | number
  | string
  | boolean
  | null
  | undefined
  | readonly NativeData[]
  | { readonly [key: string]: NativeData };

export interface NativeFunction {
  params: string[];
  call(args: PineValue[], context: NativeContext): NativeData;
}

const natives = new Map<string, NativeFunction>();

export function registerNativeFunction(
  name: string,
  params: string[],
  call: NativeFunction['call'],
) {
  natives.set(name, { params, call });
}

export function nativeFunction(name: string): NativeFunction | undefined {
  return natives.get(name);
}

/** First name segments of the registered natives (`zonetrading` for zonetrading.smc). */
export function isNativeRoot(name: string): boolean {
  for (const key of natives.keys()) {
    if (key.split('.')[0] === name) {
      return true;
    }
  }

  return false;
}

/** Plain native data as Pine values: records become objects, lists become arrays. */
export function toPineValue(value: NativeData, type = 'native'): PineValue {
  if (value === null || value === undefined) {
    return NA;
  }
  if (Array.isArray(value)) {
    const items = (value as readonly NativeData[]).map((item) => toPineValue(item, type));
    const first = items.find((item) => item !== null && !Number.isNaN(item));
    const elementType =
      typeof first === 'string'
        ? 'string'
        : typeof first === 'boolean'
          ? 'bool'
          : first instanceof PineObject
            ? type
            : 'float';

    return new PineArray(items, elementType);
  }
  if (typeof value === 'object') {
    const fields = new Map<string, PineValue>();
    for (const [key, item] of Object.entries(value as Record<string, NativeData>)) {
      fields.set(key, toPineValue(item, type));
    }

    return new PineObject(type, fields);
  }

  return value as PineValue;
}
