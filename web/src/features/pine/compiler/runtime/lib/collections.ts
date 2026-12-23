// ZoneTrading Pine runtime: array, map and matrix libraries (independent
// implementation from the Pine Script reference manual).
import { fn, type Builtin, type BuiltinTable, type CallContext } from '../core.ts';
import {
  isNa,
  NA,
  num,
  PineArray,
  PineMap,
  PineMatrix,
  PineObject,
  str,
  truthy,
  type PineValue,
} from '../values.ts';
import { toPineString } from './general.ts';

function asArray(
  ctx: CallContext,
  value: PineValue | undefined,
  name: string,
): PineArray {
  if (!(value instanceof PineArray)) {
    return ctx.rt.error(`${name}: array is na`);
  }

  return value;
}

/** v6 accepts negative indices counted from the end. */
function index(
  ctx: CallContext,
  array: PineArray,
  value: PineValue | undefined,
  name: string,
  insert = false,
) {
  let at = Math.trunc(num(value));
  const size = array.items.length;
  if (at < 0 && ctx.rt.version >= 6) {
    at += size;
  }
  if (Number.isNaN(at) || at < 0 || at > size || (!insert && at === size)) {
    return ctx.rt.error(
      `${name}: index ${Math.trunc(num(value))} out of bounds (array size ${size})`,
    );
  }

  return at;
}

const numbers = (array: PineArray) =>
  array.items.map(num).filter((value) => !Number.isNaN(value));
const total = (values: number[]) => values.reduce((a, b) => a + b, 0);
const mean = (values: number[]) => (values.length ? total(values) / values.length : NA);

function variance(values: number[], biased: boolean) {
  if (!values.length) {
    return NA;
  }
  const average = mean(values);

  return (
    total(values.map((value) => (value - average) ** 2)) /
    (biased ? values.length : values.length - 1)
  );
}

function median(values: number[]) {
  if (!values.length) {
    return NA;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);

  return sorted.length % 2
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function compare(a: PineValue, b: PineValue) {
  if (typeof a === 'string' && typeof b === 'string') {
    return a < b ? -1 : a > b ? 1 : 0;
  }

  return num(a) - num(b);
}

const descending = (value: PineValue | undefined) =>
  value === 'order.descending' || value === 'descending';

/** Pine's collection size limit: arrays and matrices hold at most 100,000 elements. */
export const MAX_ELEMENTS = 100_000;

export function checkElements(ctx: CallContext, count: number, name: string): number {
  if (count > MAX_ELEMENTS) {
    return ctx.rt.error(`${name}: allocation exceeds ${MAX_ELEMENTS} elements`);
  }

  return count;
}

function newArray(type: string): Builtin {
  return fn(
    'size, initial_value',
    (ctx, [size, initial]) =>
      new PineArray(
        Array.from(
          {
            length: checkElements(
              ctx,
              isNa(size ?? NA) ? 0 : Math.max(0, num(size)),
              `array.new_${type}`,
            ),
          },
          () =>
            initial === undefined
              ? ['float', 'int'].includes(type)
                ? NA
                : null
              : initial,
        ),
        type,
      ),
  );
}

function arrayStats(reduce: (values: number[], args: PineValue[]) => number): Builtin {
  return fn('id', (ctx, [id, ...args]) =>
    reduce(numbers(asArray(ctx, id, 'array')), args),
  );
}

const arrayLibrary: BuiltinTable = {
  'array.new': newArray('any'),
  'array.new_float': newArray('float'),
  'array.new_int': newArray('int'),
  'array.new_bool': newArray('bool'),
  'array.new_string': newArray('string'),
  'array.new_color': newArray('color'),
  'array.new_label': newArray('label'),
  'array.new_line': newArray('line'),
  'array.new_box': newArray('box'),
  'array.new_table': newArray('table'),
  'array.new_linefill': newArray('linefill'),
  'array.from': fn('arg0', (_c, args) => new PineArray([...args])),
  'array.size': fn('id', (ctx, [id]) => asArray(ctx, id, 'array.size').items.length),
  'array.get': fn('id, index', (ctx, [id, at]) => {
    const array = asArray(ctx, id, 'array.get');

    return array.items[index(ctx, array, at, 'array.get')]!;
  }),
  'array.set': fn('id, index, value', (ctx, [id, at, value]) => {
    const array = asArray(ctx, id, 'array.set');
    array.items[index(ctx, array, at, 'array.set')] = value!;

    return null;
  }),
  'array.push': fn('id, value', (ctx, [id, value]) => {
    const array = asArray(ctx, id, 'array.push');
    checkElements(ctx, array.items.length + 1, 'array.push');
    array.items.push(value!);

    return null;
  }),
  'array.unshift': fn('id, value', (ctx, [id, value]) => {
    const array = asArray(ctx, id, 'array.unshift');
    checkElements(ctx, array.items.length + 1, 'array.unshift');
    array.items.unshift(value!);

    return null;
  }),
  'array.insert': fn('id, index, value', (ctx, [id, at, value]) => {
    const array = asArray(ctx, id, 'array.insert');
    checkElements(ctx, array.items.length + 1, 'array.insert');
    array.items.splice(index(ctx, array, at, 'array.insert', true), 0, value!);

    return null;
  }),
  'array.pop': fn('id', (ctx, [id]) => {
    const array = asArray(ctx, id, 'array.pop');
    if (!array.items.length) {
      return ctx.rt.error('array.pop: cannot remove from an empty array');
    }

    return array.items.pop()!;
  }),
  'array.shift': fn('id', (ctx, [id]) => {
    const array = asArray(ctx, id, 'array.shift');
    if (!array.items.length) {
      return ctx.rt.error('array.shift: cannot remove from an empty array');
    }

    return array.items.shift()!;
  }),
  'array.remove': fn('id, index', (ctx, [id, at]) => {
    const array = asArray(ctx, id, 'array.remove');

    return array.items.splice(index(ctx, array, at, 'array.remove'), 1)[0]!;
  }),
  'array.clear': fn('id', (ctx, [id]) => {
    asArray(ctx, id, 'array.clear').items.length = 0;

    return null;
  }),
  'array.first': fn('id', (ctx, [id]) => {
    const array = asArray(ctx, id, 'array.first');
    if (!array.items.length) {
      return ctx.rt.error('array.first: array is empty');
    }

    return array.items[0]!;
  }),
  'array.last': fn('id', (ctx, [id]) => {
    const array = asArray(ctx, id, 'array.last');
    if (!array.items.length) {
      return ctx.rt.error('array.last: array is empty');
    }

    return array.items.at(-1)!;
  }),
  'array.copy': fn('id', (ctx, [id]) => {
    const array = asArray(ctx, id, 'array.copy');

    return new PineArray([...array.items], array.elementType);
  }),
  'array.slice': fn('id, index_from, index_to', (ctx, [id, from, to]) => {
    const array = asArray(ctx, id, 'array.slice');

    return new PineArray(array.items.slice(num(from), num(to)), array.elementType);
  }),
  'array.concat': fn('id1, id2', (ctx, [a, b]) => {
    const first = asArray(ctx, a, 'array.concat');
    const second = asArray(ctx, b, 'array.concat');
    checkElements(ctx, first.items.length + second.items.length, 'array.concat');
    first.items.push(...second.items);

    return first;
  }),
  'array.fill': fn('id, value, index_from, index_to', (ctx, [id, value, from, to]) => {
    const array = asArray(ctx, id, 'array.fill');
    const start = isNa(from ?? NA) ? 0 : num(from);
    const end = isNa(to ?? NA) ? array.items.length : num(to);
    for (let at = start; at < end; at++) {
      array.items[at] = value!;
    }

    return null;
  }),
  'array.reverse': fn('id', (ctx, [id]) => {
    asArray(ctx, id, 'array.reverse').items.reverse();

    return null;
  }),
  'array.includes': fn('id, value', (ctx, [id, value]) =>
    asArray(ctx, id, 'array.includes').items.some((item) => item === value),
  ),
  'array.indexof': fn('id, value', (ctx, [id, value]) =>
    asArray(ctx, id, 'array.indexof').items.indexOf(value!),
  ),
  'array.lastindexof': fn('id, value', (ctx, [id, value]) =>
    asArray(ctx, id, 'array.lastindexof').items.lastIndexOf(value!),
  ),
  'array.join': fn('id, separator', (ctx, [id, separator]) =>
    asArray(ctx, id, 'array.join')
      .items.map((item) => toPineString(item))
      .join(str(separator ?? '')),
  ),
  'array.sort': fn('id, order', (ctx, [id, order]) => {
    const array = asArray(ctx, id, 'array.sort');
    array.items.sort((a, b) => (descending(order) ? compare(b, a) : compare(a, b)));

    return null;
  }),
  'array.sort_indices': fn('id, order', (ctx, [id, order]) => {
    const array = asArray(ctx, id, 'array.sort_indices');
    const indices = array.items.map((_item, at) => at);
    indices.sort((a, b) =>
      descending(order)
        ? compare(array.items[b]!, array.items[a]!)
        : compare(array.items[a]!, array.items[b]!),
    );

    return new PineArray(indices, 'int');
  }),
  'array.binary_search': fn('id, val', (ctx, [id, value]) => {
    const items = asArray(ctx, id, 'array.binary_search').items;
    let low = 0;
    let high = items.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const order = compare(items[middle]!, value!);
      if (order === 0) {
        return middle;
      }
      if (order < 0) {
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }

    return -1;
  }),
  'array.sum': arrayStats((values) => total(values)),
  'array.avg': arrayStats((values) => mean(values)),
  'array.min': arrayStats((values, [nth]) => {
    const sorted = [...values].sort((a, b) => a - b);

    return sorted[isNa(nth ?? NA) ? 0 : num(nth)] ?? NA;
  }),
  'array.max': arrayStats((values, [nth]) => {
    const sorted = [...values].sort((a, b) => b - a);

    return sorted[isNa(nth ?? NA) ? 0 : num(nth)] ?? NA;
  }),
  'array.range': arrayStats((values) =>
    values.length ? Math.max(...values) - Math.min(...values) : NA,
  ),
  'array.median': arrayStats((values) => median(values)),
  'array.variance': arrayStats((values, [biased]) =>
    variance(values, biased === undefined || truthy(biased)),
  ),
  'array.stdev': arrayStats((values, [biased]) =>
    Math.sqrt(variance(values, biased === undefined || truthy(biased))),
  ),
  'array.mode': arrayStats((values) => {
    const counts = new Map<number, number>();
    values.forEach((value) => counts.set(value, (counts.get(value) ?? 0) + 1));
    let best = NA;
    let seen = 0;
    for (const [value, count] of counts) {
      if (count > seen || (count === seen && value < best)) {
        best = value;
        seen = count;
      }
    }

    return best;
  }),
  'array.abs': fn(
    'id',
    (ctx, [id]) => new PineArray(numbers(asArray(ctx, id, 'array.abs')).map(Math.abs)),
  ),
  'array.every': fn('id', (ctx, [id]) =>
    asArray(ctx, id, 'array.every').items.every(truthy),
  ),
  'array.some': fn('id', (ctx, [id]) =>
    asArray(ctx, id, 'array.some').items.some(truthy),
  ),
  'array.standardize': fn('id', (ctx, [id]) => {
    const values = numbers(asArray(ctx, id, 'array.standardize'));
    const average = mean(values);
    const deviation = Math.sqrt(variance(values, true));

    return new PineArray(values.map((value) => (value - average) / deviation));
  }),
  'array.covariance': fn('id1, id2, biased', (ctx, [a, b, biased]) => {
    const x = numbers(asArray(ctx, a, 'array.covariance'));
    const y = numbers(asArray(ctx, b, 'array.covariance'));
    const mx = mean(x);
    const my = mean(y);
    const sum = total(x.map((value, at) => (value - mx) * (y[at]! - my)));

    return sum / (biased === undefined || truthy(biased) ? x.length : x.length - 1);
  }),
  'array.percentrank': fn('id, index', (ctx, [id, at]) => {
    const array = asArray(ctx, id, 'array.percentrank');
    const value = num(array.items[index(ctx, array, at, 'array.percentrank')]);
    const values = numbers(array);

    return (
      (100 * values.filter((item) => item <= value).length - 100) / (values.length - 1)
    );
  }),
  'array.percentile_nearest_rank': fn('id, percentage', (ctx, [id, percentage]) => {
    const sorted = numbers(asArray(ctx, id, 'array.percentile')).sort((a, b) => a - b);

    return (
      sorted[Math.max(0, Math.ceil((num(percentage) / 100) * sorted.length) - 1)] ?? NA
    );
  }),
  'array.percentile_linear_interpolation': fn(
    'id, percentage',
    (ctx, [id, percentage]) => {
      const sorted = numbers(asArray(ctx, id, 'array.percentile')).sort((a, b) => a - b);
      const position = (num(percentage) / 100) * (sorted.length - 1);
      const low = Math.floor(position);

      return (
        sorted[low]! +
        ((sorted[Math.ceil(position)] ?? NA) - sorted[low]!) * (position - low)
      );
    },
  ),
};

// ---------- map ----------

function asMap(ctx: CallContext, value: PineValue | undefined, name: string): PineMap {
  if (!(value instanceof PineMap)) {
    return ctx.rt.error(`${name}: map is na`);
  }

  return value;
}

const mapLibrary: BuiltinTable = {
  'map.new': fn('', () => new PineMap()),
  'map.put': fn('id, key, value', (ctx, [id, key, value]) => {
    const map = asMap(ctx, id, 'map.put');
    const previous = map.entries.get(key!);
    map.entries.set(key!, value!);

    return previous ?? NA;
  }),
  'map.get': fn(
    'id, key',
    (ctx, [id, key]) => asMap(ctx, id, 'map.get').entries.get(key!) ?? NA,
  ),
  'map.contains': fn('id, key', (ctx, [id, key]) =>
    asMap(ctx, id, 'map.contains').entries.has(key!),
  ),
  'map.remove': fn('id, key', (ctx, [id, key]) => {
    const map = asMap(ctx, id, 'map.remove');
    const previous = map.entries.get(key!);
    map.entries.delete(key!);

    return previous ?? NA;
  }),
  'map.size': fn('id', (ctx, [id]) => asMap(ctx, id, 'map.size').entries.size),
  'map.clear': fn('id', (ctx, [id]) => {
    asMap(ctx, id, 'map.clear').entries.clear();

    return null;
  }),
  'map.keys': fn(
    'id',
    (ctx, [id]) => new PineArray([...asMap(ctx, id, 'map.keys').entries.keys()]),
  ),
  'map.values': fn(
    'id',
    (ctx, [id]) => new PineArray([...asMap(ctx, id, 'map.values').entries.values()]),
  ),
  'map.copy': fn('id', (ctx, [id]) => {
    const source = asMap(ctx, id, 'map.copy');
    const copy = new PineMap(source.keyType, source.valueType);
    source.entries.forEach((value, key) => copy.entries.set(key, value));

    return copy;
  }),
  'map.put_all': fn('id, id2', (ctx, [id, other]) => {
    const target = asMap(ctx, id, 'map.put_all');
    asMap(ctx, other, 'map.put_all').entries.forEach((value, key) =>
      target.entries.set(key, value),
    );

    return null;
  }),
};

// ---------- matrix ----------

function asMatrix(
  ctx: CallContext,
  value: PineValue | undefined,
  name: string,
): PineMatrix {
  if (!(value instanceof PineMatrix)) {
    return ctx.rt.error(`${name}: matrix is na`);
  }

  return value;
}

function cell(
  ctx: CallContext,
  matrix: PineMatrix,
  row: PineValue | undefined,
  column: PineValue | undefined,
  name: string,
) {
  const r = num(row);
  const c = num(column);
  if (!(r >= 0 && r < matrix.rowCount && c >= 0 && c < matrix.columnCount)) {
    return ctx.rt.error(`${name}: index out of bounds (${r}, ${c})`);
  }

  return [r, c] as const;
}

const flat = (matrix: PineMatrix) =>
  matrix.rows
    .flat()
    .map(num)
    .filter((value) => !Number.isNaN(value));

const matrixLibrary: BuiltinTable = {
  'matrix.new': fn(
    'rows, columns, initial_value',
    (ctx, [rows, columns, initial]) =>
      new PineMatrix(
        Array.from(
          {
            length:
              checkElements(
                ctx,
                (isNa(rows ?? NA) ? 0 : num(rows)) *
                  (isNa(columns ?? NA) ? 0 : num(columns)),
                'matrix.new',
              ) && (isNa(rows ?? NA) ? 0 : num(rows)),
          },
          () =>
            Array.from(
              { length: isNa(columns ?? NA) ? 0 : num(columns) },
              () => initial ?? NA,
            ),
        ),
      ),
  ),
  'matrix.get': fn('id, row, column', (ctx, [id, row, column]) => {
    const matrix = asMatrix(ctx, id, 'matrix.get');
    const [r, c] = cell(ctx, matrix, row, column, 'matrix.get');

    return matrix.rows[r]![c]!;
  }),
  'matrix.set': fn('id, row, column, value', (ctx, [id, row, column, value]) => {
    const matrix = asMatrix(ctx, id, 'matrix.set');
    const [r, c] = cell(ctx, matrix, row, column, 'matrix.set');
    matrix.rows[r]![c] = value!;

    return null;
  }),
  'matrix.rows': fn('id', (ctx, [id]) => asMatrix(ctx, id, 'matrix.rows').rowCount),
  'matrix.columns': fn(
    'id',
    (ctx, [id]) => asMatrix(ctx, id, 'matrix.columns').columnCount,
  ),
  'matrix.elements_count': fn('id', (ctx, [id]) => {
    const matrix = asMatrix(ctx, id, 'matrix.elements_count');

    return matrix.rowCount * matrix.columnCount;
  }),
  'matrix.row': fn(
    'id, row',
    (ctx, [id, row]) =>
      new PineArray([...(asMatrix(ctx, id, 'matrix.row').rows[num(row)] ?? [])]),
  ),
  'matrix.col': fn(
    'id, column',
    (ctx, [id, column]) =>
      new PineArray(
        asMatrix(ctx, id, 'matrix.col').rows.map((values) => values[num(column)]!),
      ),
  ),
  'matrix.add_row': fn('id, row, array_id', (ctx, [id, row, values]) => {
    const matrix = asMatrix(ctx, id, 'matrix.add_row');
    const at = isNa(row ?? NA) ? matrix.rowCount : num(row);
    const items =
      values instanceof PineArray
        ? [...values.items]
        : Array.from({ length: matrix.columnCount }, () => NA);
    matrix.rows.splice(at, 0, items);

    return null;
  }),
  'matrix.add_col': fn('id, column, array_id', (ctx, [id, column, values]) => {
    const matrix = asMatrix(ctx, id, 'matrix.add_col');
    const at = isNa(column ?? NA) ? matrix.columnCount : num(column);
    if (!matrix.rowCount && values instanceof PineArray) {
      matrix.rows = values.items.map(() => []);
    }
    matrix.rows.forEach((row, r) =>
      row.splice(at, 0, values instanceof PineArray ? values.items[r]! : NA),
    );

    return null;
  }),
  'matrix.remove_row': fn('id, row', (ctx, [id, row]) => {
    const matrix = asMatrix(ctx, id, 'matrix.remove_row');

    return new PineArray(
      matrix.rows.splice(isNa(row ?? NA) ? matrix.rowCount - 1 : num(row), 1)[0] ?? [],
    );
  }),
  'matrix.remove_col': fn('id, column', (ctx, [id, column]) => {
    const matrix = asMatrix(ctx, id, 'matrix.remove_col');
    const at = isNa(column ?? NA) ? matrix.columnCount - 1 : num(column);

    return new PineArray(matrix.rows.map((row) => row.splice(at, 1)[0]!));
  }),
  'matrix.fill': fn('id, value', (ctx, [id, value]) => {
    const matrix = asMatrix(ctx, id, 'matrix.fill');
    matrix.rows = matrix.rows.map((row) => row.map(() => value!));

    return null;
  }),
  'matrix.copy': fn(
    'id',
    (ctx, [id]) =>
      new PineMatrix(asMatrix(ctx, id, 'matrix.copy').rows.map((row) => [...row])),
  ),
  'matrix.transpose': fn('id', (ctx, [id]) => {
    const matrix = asMatrix(ctx, id, 'matrix.transpose');

    return new PineMatrix(
      Array.from({ length: matrix.columnCount }, (_v, c) =>
        matrix.rows.map((row) => row[c]!),
      ),
    );
  }),
  'matrix.sum': fn('id1, id2', (ctx, [a, b]) => {
    const left = asMatrix(ctx, a, 'matrix.sum');

    return new PineMatrix(
      left.rows.map((row, r) =>
        row.map(
          (value, c) =>
            num(value) + (b instanceof PineMatrix ? num(b.rows[r]![c]) : num(b)),
        ),
      ),
    );
  }),
  'matrix.mult': fn('id1, id2', (ctx, [a, b]) => {
    const left = asMatrix(ctx, a, 'matrix.mult');
    if (!(b instanceof PineMatrix)) {
      return new PineMatrix(
        left.rows.map((row) => row.map((value) => num(value) * num(b))),
      );
    }

    return new PineMatrix(
      left.rows.map((row) =>
        Array.from({ length: b.columnCount }, (_v, c) =>
          row.reduce<number>((acc, value, k) => acc + num(value) * num(b.rows[k]![c]), 0),
        ),
      ),
    );
  }),
  'matrix.avg': fn('id', (ctx, [id]) => mean(flat(asMatrix(ctx, id, 'matrix.avg')))),
  'matrix.min': fn('id', (ctx, [id]) =>
    Math.min(...flat(asMatrix(ctx, id, 'matrix.min'))),
  ),
  'matrix.max': fn('id', (ctx, [id]) =>
    Math.max(...flat(asMatrix(ctx, id, 'matrix.max'))),
  ),
  'matrix.median': fn('id', (ctx, [id]) =>
    median(flat(asMatrix(ctx, id, 'matrix.median'))),
  ),
  'matrix.reshape': fn('id, rows, columns', (ctx, [id, rows, columns]) => {
    const matrix = asMatrix(ctx, id, 'matrix.reshape');
    const values = matrix.rows.flat();
    const c = num(columns);
    matrix.rows = Array.from({ length: num(rows) }, (_v, r) =>
      values.slice(r * c, r * c + c),
    );

    return null;
  }),
};

export const collectionsLibrary: BuiltinTable = {
  ...arrayLibrary,
  ...mapLibrary,
  ...matrixLibrary,
};

/** Namespace used for `value.method()` calls on built-in collection values. */
export function methodNamespace(value: PineValue): string | null {
  if (value instanceof PineArray) {
    return 'array';
  }
  if (value instanceof PineMap) {
    return 'map';
  }
  if (value instanceof PineMatrix) {
    return 'matrix';
  }
  if (value instanceof PineObject && value.type !== 'udt') {
    return value.type;
  }
  if (typeof value === 'string') {
    return 'str';
  }

  return null;
}
