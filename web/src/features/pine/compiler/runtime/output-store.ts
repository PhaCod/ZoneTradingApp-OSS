// ZoneTrading Pine runtime: collects plots, shapes, fills, colours, candles, drawing
// objects, alerts and logs, and exports them in the renderer's PineOutputs format
// (independent implementation).
import type { JsonObject } from '../../../../shared/types/json.ts';
import type {
  PineCandles,
  PineColorSeries,
  PineDeclaration,
  PineFill,
  PineHline,
  PineOutputs,
  PinePlot,
  PineShape,
} from '../../runtime/types.ts';
import { isNa, num, PineArray, PineObject, str, type PineValue } from './values.ts';

export const DEFAULT_COLOR = '#2962ffff';

/** Records are sorted by the call's source position, then by first execution. */
interface Ordered {
  order: number;
  created: number;
}

export interface PlotRecord extends Ordered {
  plot: Omit<PinePlot, 'id' | 'values' | 'colors'>;
  values: Float64Array;
  colors: (string | null)[] | null;
}

export interface HlineRecord extends Ordered {
  hline: Omit<PineHline, 'id'>;
}

export interface FillRecord extends Ordered {
  a: PlotRecord | HlineRecord | null;
  b: PlotRecord | HlineRecord | null;
  title: string;
  display: string;
  color?: string;
  colors: (string | null)[] | null;
  grad: (readonly [string, string, number, number] | null)[] | null;
}

export interface ColorRecord extends Ordered {
  series: PineColorSeries & { colors: (string | null)[] };
}

export interface ShapeRecord extends Ordered {
  shape: PineShape;
}

export interface CandleRecord extends Ordered {
  candles: PineCandles;
}

/** Reference value returned by plot()/hline() for fill(). */
export class OutputRef extends PineObject {
  readonly record: PlotRecord | HlineRecord;

  constructor(kind: 'plot' | 'hline', record: PlotRecord | HlineRecord) {
    super(`${kind}_ref`, new Map());
    this.record = record;
  }
}

export const DRAWING_KINDS = {
  label: 'labels',
  line: 'lines',
  box: 'boxes',
  table: 'tables',
  polyline: 'polylines',
  linefill: 'linefills',
} as const;

export type DrawingType = keyof typeof DRAWING_KINDS;

export class OutputStore {
  readonly bars: number;
  readonly plots = new Map<object, PlotRecord>();
  readonly hlines = new Map<object, HlineRecord>();
  readonly fills = new Map<object, FillRecord>();
  readonly bgcolors = new Map<object, ColorRecord>();
  readonly barcolors = new Map<object, ColorRecord>();
  readonly shapes = new Map<object, ShapeRecord>();
  readonly candles = new Map<object, CandleRecord>();
  readonly drawings = new Map<DrawingType, PineObject[]>();
  readonly drawingIds = new WeakMap<PineObject, number>();
  readonly limits: Partial<Record<DrawingType, number>> = {};
  readonly alerts: PineOutputs['alerts'] = [];
  readonly logs: PineOutputs['logs'] = [];
  private created = 0;
  private nextDrawingId = 1;

  constructor(bars: number) {
    this.bars = bars;
  }

  stamp(order: number): Ordered {
    this.created += 1;

    return { order, created: this.created };
  }

  numbers(): Float64Array {
    return new Float64Array(this.bars).fill(Number.NaN);
  }

  colorsArray(): (string | null)[] {
    return new Array<string | null>(this.bars).fill(null);
  }

  /** Registers a new drawing and deletes the oldest ones over the script's limit. */
  addDrawing(type: DrawingType, object: PineObject) {
    this.drawingIds.set(object, this.nextDrawingId++);
    const list = this.drawings.get(type) ?? [];
    list.push(object);
    this.drawings.set(type, list);
    const limit =
      type === 'table' || type === 'linefill' ? Infinity : (this.limits[type] ?? 50);
    let alive = list.filter((item) => !item.deleted).length;
    for (const item of list) {
      if (alive <= limit) {
        break;
      }
      if (!item.deleted) {
        item.deleted = true;
        alive -= 1;
      }
    }
    if (list.length > 4 * Math.max(limit === Infinity ? 500 : limit, 50)) {
      this.drawings.set(
        type,
        list.filter((item) => !item.deleted),
      );
    }
  }

  export(decl: PineDeclaration, from = 0): PineOutputs {
    const sorted = <T extends Ordered>(records: Iterable<T>) =>
      [...records].sort((a, b) => a.order - b.order || a.created - b.created);
    const plots = sorted(this.plots.values());
    const hlines = sorted(this.hlines.values());
    const reference = (record: PlotRecord | HlineRecord | null) => {
      if (!record) {
        return null;
      }
      const plot = plots.indexOf(record as PlotRecord);

      return plot >= 0 ? { plot } : { hline: hlines.indexOf(record as HlineRecord) };
    };

    return {
      from,
      n: this.bars,
      decl,
      plots: plots.map((record, id) => ({
        ...record.plot,
        id,
        values: record.values,
        colors: record.colors,
      })),
      hlines: hlines.map((record, id) => ({ ...record.hline, id })),
      fills: sorted(this.fills.values()).map((record) => ({
        a: reference(record.a),
        b: reference(record.b),
        title: record.title,
        display: record.display,
        ...(record.color ? { color: record.color } : {}),
        colors: record.colors,
        grad: record.grad,
      })) as PineFill[],
      bgcolors: sorted(this.bgcolors.values()).map((record) => record.series),
      barcolors: sorted(this.barcolors.values()).map((record) => record.series),
      shapes: sorted(this.shapes.values()).map((record) => record.shape),
      candles: sorted(this.candles.values()).map((record) => record.candles),
      drawings: this.exportDrawings(),
      alerts: this.alerts,
      logs: this.logs,
    };
  }

  private exportDrawings() {
    const alive = (type: DrawingType) =>
      (this.drawings.get(type) ?? []).filter((item) => !item.deleted);
    const id = (object: PineObject) => this.drawingIds.get(object) ?? 0;
    const field = (object: PineObject, name: string, fallback: PineValue = null) => {
      const value = object.fields.get(name);

      return value === undefined || (isNa(value) && fallback !== null) ? fallback : value;
    };
    const color = (object: PineObject, name: string, fallback: string | null) => {
      const value = object.fields.get(name);

      return value === undefined
        ? fallback
        : typeof value === 'string'
          ? value
          : NA_COLOR;
    };
    const text = (object: PineObject, name: string) => str(object.fields.get(name));
    const number = (object: PineObject, name: string) => {
      const value = num(object.fields.get(name));

      return Number.isNaN(value) ? null : value;
    };
    const fo = (object: PineObject) => object.fields.get('force_overlay') === true;
    const lines = new Set(alive('line'));

    return {
      labels: alive('label').map((object) => ({
        fo: fo(object),
        id: id(object),
        x: number(object, 'x'),
        y: number(object, 'y'),
        text: text(object, 'text'),
        xloc: field(object, 'xloc', 'bar_index'),
        yloc: field(object, 'yloc', 'price'),
        color: color(object, 'color', DEFAULT_COLOR),
        style: field(object, 'style', 'label_down'),
        textcolor: color(object, 'textcolor', '#ffffffff'),
        size: field(object, 'size', 'normal'),
        textalign: field(object, 'textalign', 'center'),
        tooltip: text(object, 'tooltip'),
        fontfamily: field(object, 'text_font_family', 'default'),
        formatting: field(object, 'text_formatting', 'none'),
      })),
      lines: [...lines].map((object) => ({
        fo: fo(object),
        id: id(object),
        x1: number(object, 'x1'),
        y1: number(object, 'y1'),
        x2: number(object, 'x2'),
        y2: number(object, 'y2'),
        xloc: field(object, 'xloc', 'bar_index'),
        extend: field(object, 'extend', 'none'),
        color: color(object, 'color', DEFAULT_COLOR),
        style: field(object, 'style', 'solid'),
        width: number(object, 'width') ?? 1,
      })),
      boxes: alive('box').map((object) => ({
        fo: fo(object),
        id: id(object),
        left: number(object, 'left'),
        top: number(object, 'top'),
        right: number(object, 'right'),
        bottom: number(object, 'bottom'),
        xloc: field(object, 'xloc', 'bar_index'),
        extend: field(object, 'extend', 'none'),
        bordercolor: color(object, 'border_color', DEFAULT_COLOR),
        borderwidth: number(object, 'border_width') ?? 1,
        borderstyle: field(object, 'border_style', 'solid'),
        bgcolor: color(object, 'bgcolor', '#2962ff19'),
        text: text(object, 'text'),
        textcolor: color(object, 'text_color', '#000000ff'),
        textsize: field(object, 'text_size', 'auto'),
        halign: field(object, 'text_halign', 'center'),
        valign: field(object, 'text_valign', 'center'),
        fontfamily: field(object, 'text_font_family', 'default'),
        formatting: field(object, 'text_formatting', 'none'),
        wrap: field(object, 'text_wrap', 'none'),
      })),
      tables: alive('table').map((object) => ({
        fo: fo(object),
        id: id(object),
        position: field(object, 'position', 'top_right'),
        cols: number(object, 'columns') ?? 0,
        rows: number(object, 'rows') ?? 0,
        bgcolor: color(object, 'bgcolor', null),
        framecolor: color(object, 'frame_color', null),
        framewidth: number(object, 'frame_width') ?? 0,
        bordercolor: color(object, 'border_color', null),
        borderwidth: number(object, 'border_width') ?? 0,
        cells: [...(object instanceof TableObject ? object.cells.values() : [])].map(
          (cell) => ({
            c: number(cell, 'column') ?? 0,
            r: number(cell, 'row') ?? 0,
            text: text(cell, 'text'),
            width: number(cell, 'width') ?? 0,
            height: number(cell, 'height') ?? 0,
            textcolor: color(cell, 'text_color', '#000000ff'),
            halign: field(cell, 'text_halign', 'center'),
            valign: field(cell, 'text_valign', 'center'),
            size: field(cell, 'text_size', 'normal'),
            bgcolor: color(cell, 'bgcolor', null),
            tooltip: text(cell, 'tooltip'),
            fontfamily: field(cell, 'text_font_family', 'default'),
            formatting: field(cell, 'text_formatting', 'none'),
          }),
        ),
        merges: object instanceof TableObject ? object.merges : [],
      })),
      polylines: alive('polyline').map((object) => {
        const points = object.fields.get('points');

        return {
          fo: fo(object),
          id: id(object),
          points:
            points instanceof PineArray
              ? points.items
                  .filter((point): point is PineObject => point instanceof PineObject)
                  .map((point) => ({
                    __k: 'point',
                    index: number(point, 'index'),
                    time: number(point, 'time'),
                    price: number(point, 'price'),
                  }))
              : [],
          curved: object.fields.get('curved') === true,
          closed: object.fields.get('closed') === true,
          xloc: field(object, 'xloc', 'bar_index'),
          color: color(object, 'line_color', DEFAULT_COLOR),
          fill: color(object, 'fill_color', null),
          style: field(object, 'line_style', 'solid'),
          width: number(object, 'line_width') ?? 1,
        };
      }),
      linefills: alive('linefill')
        .filter((object) => {
          const a = object.fields.get('line1');
          const b = object.fields.get('line2');

          return (
            a instanceof PineObject &&
            b instanceof PineObject &&
            lines.has(a) &&
            lines.has(b)
          );
        })
        .map((object) => ({
          id: id(object),
          line1: id(object.fields.get('line1') as PineObject),
          line2: id(object.fields.get('line2') as PineObject),
          color: color(object, 'color', DEFAULT_COLOR),
        })),
    };
  }
}

/** table.new() object; its cells are PineObjects keyed `column:row`. */
export class TableObject extends PineObject {
  readonly cells = new Map<string, PineObject>();
  readonly merges: JsonObject[] = [];

  constructor(fields: Map<string, PineValue>) {
    super('table', fields);
  }
}

/** na colors export as fully transparent so renderers never see a missing colour. */
export const NA_COLOR = '#00000000';

export const naColor = (value: PineValue | undefined): string | null =>
  typeof value === 'string' ? value : NA_COLOR;
