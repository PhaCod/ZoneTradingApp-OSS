// ZoneTrading Pine runtime: label, line, box, table, polyline, linefill and
// chart.point (independent implementation from the Pine Script reference).
import { fn, type Builtin, type BuiltinTable, type CallContext } from '../core.ts';
import { DRAWING_KINDS, TableObject, type DrawingType } from '../output-store.ts';
import { isNa, NA, num, PineArray, PineObject, type PineValue } from '../values.ts';

export const DRAWING_TYPES = new Set(Object.keys(DRAWING_KINDS));

const PARAMS: Record<DrawingType, string> = {
  label:
    'x, y, text, xloc, yloc, color, style, textcolor, size, textalign, tooltip, text_font_family, force_overlay, text_formatting',
  line: 'x1, y1, x2, y2, xloc, extend, color, style, width, force_overlay',
  box: 'left, top, right, bottom, border_color, border_width, border_style, extend, xloc, bgcolor, text, text_size, text_color, text_halign, text_valign, text_wrap, text_font_family, force_overlay, text_formatting',
  table:
    'position, columns, rows, bgcolor, frame_color, frame_width, border_color, border_width, force_overlay',
  polyline:
    'points, curved, closed, xloc, line_color, fill_color, line_style, line_width, force_overlay',
  linefill: 'line1, line2, color',
};

/** Coordinates replaced by chart.point arguments in the point overloads. */
const POINT_FIELDS: Partial<Record<DrawingType, [string, string][]>> = {
  label: [['x', 'y']],
  line: [
    ['x1', 'y1'],
    ['x2', 'y2'],
  ],
  box: [
    ['left', 'top'],
    ['right', 'bottom'],
  ],
};

const names = (params: string) => params.split(',').map((item) => item.trim());

function asObject(
  ctx: CallContext,
  value: PineValue | undefined,
  name: string,
): PineObject {
  if (!(value instanceof PineObject) || value.deleted) {
    return ctx.rt.error(`${name}: the object is na or was deleted`);
  }

  return value;
}

const isPoint = (value: PineValue | undefined): value is PineObject =>
  value instanceof PineObject && value.type === 'chart.point';

/** x of a chart.point for an object placed with `xloc`. */
function pointX(point: PineObject, xloc: PineValue | undefined): PineValue {
  return point.fields.get(xloc === 'bar_time' ? 'time' : 'index') ?? NA;
}

function create(type: DrawingType): Builtin {
  const params = PARAMS[type];
  const all = names(params);

  return fn(params, (ctx, args) => {
    const fields = new Map<string, PineValue>();
    const pairs = POINT_FIELDS[type];
    const pointCount = pairs?.length ?? 0;
    if (pairs && isPoint(args[0])) {
      // label.new(point, text, …), line.new(first, second, …), box.new(top_left, bottom_right, …)
      const rest = all.slice(pointCount * 2);
      // Named arguments sit at their original parameter slots, so only the
      // positional ones shift onto the point overload's parameters.
      const positional = ctx.positional ?? args.length;
      rest.forEach((name, at) => {
        const value = pointCount + at < positional ? args[pointCount + at] : undefined;
        if (value !== undefined) {
          fields.set(name, value);
        }
      });
      for (const [name, value] of Object.entries(ctx.named)) {
        fields.set(name, value);
      }
      pairs.forEach(([x, y], at) => {
        const point = args[at];
        if (isPoint(point)) {
          fields.set(x, pointX(point, fields.get('xloc')));
          fields.set(y, point.fields.get('price') ?? NA);
        }
      });
    } else {
      all.forEach((name, at) => {
        if (args[at] !== undefined) {
          fields.set(name, args[at]!);
        }
      });
    }
    const object =
      type === 'table' ? new TableObject(fields) : new PineObject(type, fields);
    ctx.rt.out.addDrawing(type, object);

    return object;
  });
}

function setPoint(
  object: PineObject,
  [x, y]: [string, string],
  point: PineValue | undefined,
) {
  if (isPoint(point)) {
    object.fields.set(x, pointX(point, object.fields.get('xloc')));
    object.fields.set(y, point.fields.get('price') ?? NA);
  }
}

/** Setter field lists, for setters that take several values or differ by type. */
const SETTERS: Record<string, string[]> = {
  'label.set_xy': ['x', 'y'],
  'label.set_xloc': ['x', 'xloc'],
  'line.set_xy1': ['x1', 'y1'],
  'line.set_xy2': ['x2', 'y2'],
  'line.set_xloc': ['x1', 'x2', 'xloc'],
  'box.set_lefttop': ['left', 'top'],
  'box.set_rightbottom': ['right', 'bottom'],
  'box.set_xloc': ['left', 'right', 'xloc'],
};
const POINT_SETTERS: Record<string, [string, string]> = {
  'label.set_point': ['x', 'y'],
  'line.set_first_point': ['x1', 'y1'],
  'line.set_second_point': ['x2', 'y2'],
  'box.set_top_left_point': ['left', 'top'],
  'box.set_bottom_right_point': ['right', 'bottom'],
};

function tableCell(
  table: TableObject,
  column: PineValue | undefined,
  row: PineValue | undefined,
) {
  const key = `${num(column)}:${num(row)}`;
  let cell = table.cells.get(key);
  if (!cell) {
    cell = new PineObject(
      'table.cell',
      new Map<string, PineValue>([
        ['column', num(column)],
        ['row', num(row)],
      ]),
    );
    table.cells.set(key, cell);
  }

  return cell;
}

const asTable = (ctx: CallContext, value: PineValue | undefined, name: string) => {
  const table = asObject(ctx, value, name);
  if (!(table instanceof TableObject)) {
    return ctx.rt.error(`${name}: not a table`);
  }

  return table;
};

/** `label.set_text`, `line.get_y1`, `table.cell_set_bgcolor`… resolved by name. */
export function drawingAccessor(name: string): Builtin | null {
  const cellSetter = /^table\.cell_set_(\w+)$/.exec(name);
  if (cellSetter) {
    return fn('table_id, column, row, value', (ctx, [id, column, row, value]) => {
      tableCell(asTable(ctx, id, name), column, row).fields.set(
        cellSetter[1]!,
        value ?? NA,
      );

      return null;
    });
  }
  const match = /^(label|line|box|table|polyline|linefill)\.(set|get)_(\w+)$/.exec(name);
  if (!match) {
    return null;
  }
  const type = match[1]!;
  const field = match[3]!;
  if (match[2] === 'get') {
    return fn('id, x', (ctx, [id, x]) => {
      const object = asObject(ctx, id, name);
      if (type === 'line' && field === 'price') {
        const x1 = num(object.fields.get('x1'));
        const y1 = num(object.fields.get('y1'));
        const x2 = num(object.fields.get('x2'));
        const y2 = num(object.fields.get('y2'));

        return x2 === x1 ? y1 : y1 + ((y2 - y1) * (num(x) - x1)) / (x2 - x1);
      }
      const value = object.fields.get(field);

      return value === undefined ? (field === 'text' ? '' : NA) : value;
    });
  }
  const point = POINT_SETTERS[name];
  if (point) {
    return fn('id, point', (ctx, [id, value]) => {
      setPoint(asObject(ctx, id, name), point, value);

      return null;
    });
  }
  const keys = SETTERS[name] ?? [field];

  return fn(['id', ...keys].join(', '), (ctx, [id, ...values]) => {
    const object = asObject(ctx, id, name);
    keys.forEach((key, at) => {
      if (values[at] !== undefined) {
        object.fields.set(key, values[at]!);
      }
    });

    return null;
  });
}

function library(type: DrawingType): BuiltinTable {
  return {
    [`${type}.new`]: create(type),
    [`${type}.delete`]: fn('id', (_ctx, [id]) => {
      if (id instanceof PineObject) {
        id.deleted = true;
      }

      return null;
    }),
    [`${type}.copy`]: fn('id', (ctx, [id]) => {
      const source = asObject(ctx, id, `${type}.copy`);
      const fields = new Map(source.fields);
      const copy =
        type === 'table' ? new TableObject(fields) : new PineObject(type, fields);
      ctx.rt.out.addDrawing(type, copy);

      return copy;
    }),
    [`${type}.all`]: fn(
      '',
      (ctx) =>
        new PineArray(
          (ctx.rt.out.drawings.get(type) ?? []).filter((item) => !item.deleted),
          type,
        ),
    ),
  };
}

const point = (
  time: PineValue | undefined,
  index: PineValue | undefined,
  price: PineValue | undefined,
) =>
  new PineObject(
    'chart.point',
    new Map<string, PineValue>([
      ['time', time ?? NA],
      ['index', index ?? NA],
      ['price', price ?? NA],
    ]),
  );

export const drawingsLibrary: BuiltinTable = {
  ...Object.fromEntries(
    (Object.keys(DRAWING_KINDS) as DrawingType[]).flatMap((type) =>
      Object.entries(library(type)),
    ),
  ),
  'table.cell': fn(
    'table_id, column, row, text, width, height, text_color, text_halign, text_valign, text_size, bgcolor, tooltip, text_font_family, text_formatting',
    (ctx, args) => {
      const table = asTable(ctx, args[0], 'table.cell');
      const cell = tableCell(table, args[1], args[2]);
      const keys = names(
        'text, width, height, text_color, text_halign, text_valign, text_size, bgcolor, tooltip, text_font_family, text_formatting',
      );
      keys.forEach((key, at) => {
        const value = args[at + 3];
        if (value !== undefined) {
          cell.fields.set(key, value);
        }
      });

      return null;
    },
  ),
  'table.clear': fn(
    'table_id, start_column, start_row, end_column, end_row',
    (ctx, [id, startColumn, startRow, endColumn, endRow]) => {
      const table = asTable(ctx, id, 'table.clear');
      const c0 = num(startColumn);
      const r0 = num(startRow);
      const c1 = isNa(endColumn ?? NA) ? c0 : num(endColumn);
      const r1 = isNa(endRow ?? NA) ? r0 : num(endRow);
      for (const [key, cell] of table.cells) {
        const c = num(cell.fields.get('column'));
        const r = num(cell.fields.get('row'));
        if (c >= c0 && c <= c1 && r >= r0 && r <= r1) {
          table.cells.delete(key);
        }
      }

      return null;
    },
  ),
  'table.merge_cells': fn(
    'table_id, start_column, start_row, end_column, end_row',
    (ctx, [id, startColumn, startRow, endColumn, endRow]) => {
      asTable(ctx, id, 'table.merge_cells').merges.push({
        c0: num(startColumn),
        r0: num(startRow),
        c1: num(endColumn),
        r1: num(endRow),
      });

      return null;
    },
  ),
  'chart.point.new': fn('time, index, price', (_c, [time, index, price]) =>
    point(time, index, price),
  ),
  'chart.point.from_index': fn('index, price', (_c, [index, price]) =>
    point(NA, index, price),
  ),
  'chart.point.from_time': fn('time, price', (_c, [time, price]) =>
    point(time, NA, price),
  ),
  'chart.point.now': fn('price', (ctx, [price]) =>
    point(
      ctx.rt.bars.t[ctx.rt.bar],
      ctx.rt.bar,
      isNa(price ?? NA) ? ctx.rt.bars.c[ctx.rt.bar] : price,
    ),
  ),
  'chart.point.copy': fn('id', (_c, [id]) =>
    id instanceof PineObject ? new PineObject('chart.point', new Map(id.fields)) : null,
  ),
};
