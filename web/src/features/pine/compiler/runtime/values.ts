// ZoneTrading Pine runtime: value model (independent implementation).
//
// Numbers use NaN for `na`; every other type uses null. Objects (arrays, maps,
// matrices, UDT instances, drawings) are reference values like in Pine.

export type PineValue =
  | number
  | boolean
  | string
  | null
  | Tuple
  | PineArray
  | PineMap
  | PineMatrix
  | PineObject
  | EnumValue
  | PineValue[];

export class Tuple {
  readonly items: PineValue[];

  constructor(items: PineValue[]) {
    this.items = items;
  }
}

export class PineArray {
  items: PineValue[];
  readonly elementType: string;

  constructor(items: PineValue[], elementType = 'float') {
    this.items = items;
    this.elementType = elementType;
  }
}

export class PineMap {
  readonly entries = new Map<PineValue, PineValue>();
  readonly keyType: string;
  readonly valueType: string;

  constructor(keyType = 'string', valueType = 'float') {
    this.keyType = keyType;
    this.valueType = valueType;
  }
}

export class PineMatrix {
  rows: PineValue[][];
  readonly elementType: string;

  constructor(rows: PineValue[][], elementType = 'float') {
    this.rows = rows;
    this.elementType = elementType;
  }

  get rowCount() {
    return this.rows.length;
  }

  get columnCount() {
    return this.rows[0]?.length ?? 0;
  }
}

/** Instance of a user-defined type or a built-in object (label, line, box…). */
export class PineObject {
  readonly type: string;
  readonly fields: Map<string, PineValue>;
  deleted = false;

  constructor(type: string, fields: Map<string, PineValue>) {
    this.type = type;
    this.fields = fields;
  }
}

export class EnumValue {
  readonly enumName: string;
  readonly name: string;
  readonly title: string;

  constructor(enumName: string, name: string, title: string) {
    this.enumName = enumName;
    this.name = name;
    this.title = title;
  }
}

export const NA = Number.NaN;

export function isNa(value: PineValue | undefined): boolean {
  return (
    value === null ||
    value === undefined ||
    (typeof value === 'number' && Number.isNaN(value)) ||
    (value instanceof PineObject && value.deleted && value.type !== 'udt')
  );
}

export function num(value: PineValue | undefined): number {
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }

  return Number.NaN;
}

export function truthy(value: PineValue | undefined): boolean {
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    return !Number.isNaN(value) && value !== 0;
  }

  return value !== null && value !== undefined;
}

export function str(value: PineValue | undefined): string {
  return typeof value === 'string' ? value : '';
}

// ---------- colors ----------

export interface Rgba {
  r: number;
  g: number;
  b: number;
  /** Transparency 0 (opaque) … 100 (invisible), as in Pine. */
  t: number;
}

const hex2 = (value: number) =>
  Math.max(0, Math.min(255, Math.round(value)))
    .toString(16)
    .padStart(2, '0');

export function parseColor(value: PineValue | undefined): Rgba | null {
  if (typeof value !== 'string' || !value.startsWith('#')) {
    return null;
  }
  const raw = value.slice(1);
  if (raw.length !== 6 && raw.length !== 8) {
    return null;
  }
  const alpha = raw.length === 8 ? Number.parseInt(raw.slice(6), 16) / 255 : 1;

  return {
    r: Number.parseInt(raw.slice(0, 2), 16),
    g: Number.parseInt(raw.slice(2, 4), 16),
    b: Number.parseInt(raw.slice(4, 6), 16),
    t: Math.round((1 - alpha) * 10000) / 100,
  };
}

/** Lower-case `#rrggbbaa`, the form the chart renderer consumes. */
export function formatColor({ r, g, b, t }: Rgba): string {
  const transparency = Math.max(0, Math.min(100, Number.isNaN(t) ? 0 : t));

  return `#${hex2(r)}${hex2(g)}${hex2(b)}${hex2((1 - transparency / 100) * 255)}`;
}

/** Built-in palette from the current Pine Script reference. */
export const COLORS: Record<string, string> = {
  aqua: '#00bcd4ff',
  black: '#363a45ff',
  blue: '#2962ffff',
  fuchsia: '#e040fbff',
  gray: '#787b86ff',
  green: '#4caf50ff',
  lime: '#00e676ff',
  maroon: '#880e4fff',
  navy: '#311b92ff',
  olive: '#808000ff',
  orange: '#ff9800ff',
  purple: '#9c27b0ff',
  red: '#f23645ff',
  silver: '#b2b5beff',
  teal: '#089981ff',
  white: '#ffffffff',
  yellow: '#fdd835ff',
};
