// ZoneTrading Pine runtime: incremental execution checkpoint cache & reference-preserving
// state cloner for bit-for-bit parity between incremental updates and full-history runs.
import type { JsonObject, JsonValue } from '../../../shared/types/json.ts';
import { Broker } from '../compiler/runtime/broker.ts';
import { Series, type Bars, type RunMeta } from '../compiler/runtime/core.ts';
import {
  OutputRef,
  OutputStore,
  TableObject,
  type CandleRecord,
  type ColorRecord,
  type DrawingType,
  type FillRecord,
  type HlineRecord,
  type PlotRecord,
  type ShapeRecord,
} from '../compiler/runtime/output-store.ts';
import {
  EnumValue,
  PineArray,
  PineMap,
  PineMatrix,
  PineObject,
  Tuple,
  type PineValue,
} from '../compiler/runtime/values.ts';

export interface IncrementalStats {
  hit: boolean;
  barsExecuted: number;
  totalBars: number;
  checkpointBar: number;
}

export interface IncrementalCheckpoint<TSnapshot = unknown> {
  source: string;
  checkpointBar: number;
  barsPrefix: Bars;
  inputsKey: string;
  metaKey: string;
  snapshot: TSnapshot;
}

/** Copies the first `count` bars so external mutations cannot corrupt prefix checks. */
export function sliceBarsPrefix(bars: Bars, count: number): Bars {
  return {
    t: bars.t.slice(0, count),
    o: bars.o.slice(0, count),
    h: bars.h.slice(0, count),
    l: bars.l.slice(0, count),
    c: bars.c.slice(0, count),
    v: bars.v.slice(0, count),
  };
}

/** Exact bit-for-bit equality of bars `0 .. count - 1` across all OHLCV columns. */
export function barsPrefixEqual(prefix: Bars, next: Bars, count: number): boolean {
  if (prefix.t.length < count || next.t.length < count) {
    return false;
  }
  const { t: pt, o: po, h: ph, l: pl, c: pc, v: pv } = prefix;
  const { t: nt, o: no, h: nh, l: nl, c: nc, v: nv } = next;
  for (let i = 0; i < count; i++) {
    if (
      !Object.is(pt[i], nt[i]) ||
      !Object.is(po[i], no[i]) ||
      !Object.is(ph[i], nh[i]) ||
      !Object.is(pl[i], nl[i]) ||
      !Object.is(pc[i], nc[i]) ||
      !Object.is(pv[i], nv[i])
    ) {
      return false;
    }
  }

  return true;
}

function canonicalJson(value: JsonValue | undefined): string {
  if (value === undefined) {
    return 'undefined';
  }
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();

  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

export function canonicalInputsKey(inputs?: JsonObject): string {
  return inputs ? canonicalJson(inputs) : '{}';
}

/**
 * Key of RunMeta fields that can affect historical bars `< checkpointBar`.
 * `now` and `lastBarRealtime` are excluded here because any script that reads
 * `timenow` or tail-dependent `barstate.*` on historical bars opts out of checkpointing.
 */
export function canonicalMetaKey(meta: RunMeta): string {
  return JSON.stringify([
    meta.ticker,
    meta.tickerid ?? null,
    meta.tfSeconds,
    meta.timezone ?? null,
    meta.mintick ?? null,
    meta.currency ?? null,
    meta.basecurrency ?? null,
    meta.mainTfSeconds ?? null,
    meta.chartBg ?? null,
    meta.chartFg ?? null,
    meta.visibleLeft ?? null,
    meta.visibleRight ?? null,
    Boolean(meta.replay),
  ]);
}

function resizeFloat64(source: Float64Array, targetLength: number): Float64Array {
  const next = new Float64Array(targetLength).fill(Number.NaN);
  next.set(
    source.length <= targetLength ? source : source.subarray(0, targetLength),
  );

  return next;
}

function resizeUint8(source: Uint8Array, targetLength: number): Uint8Array {
  const next = new Uint8Array(targetLength);
  next.set(
    source.length <= targetLength ? source : source.subarray(0, targetLength),
  );

  return next;
}

function resizeNullableArray<T>(
  source: (T | null)[],
  targetLength: number,
  cloneItem?: (item: T) => T,
): (T | null)[] {
  const next = new Array<T | null>(targetLength).fill(null);
  const copyLength = Math.min(source.length, targetLength);
  for (let i = 0; i < copyLength; i++) {
    const item = source[i]!;
    next[i] = item === null || !cloneItem ? item : cloneItem(item);
  }

  return next;
}

function resizeNumberArray(source: number[], targetLength: number): number[] {
  const next = new Array<number>(targetLength).fill(Number.NaN);
  const copyLength = Math.min(source.length, targetLength);
  for (let i = 0; i < copyLength; i++) {
    next[i] = source[i]!;
  }

  return next;
}

export interface RuntimeCloner {
  readonly seen: Map<object, object>;
  cloneAny<T>(value: T): T;
  cloneOutputStore(source: OutputStore, targetBars: number): OutputStore;
  cloneBroker(source: Broker, nextBars: Bars): Broker;
}

/**
 * Reference-preserving deep cloner for Pine runtime state (Series, PineValues,
 * TA state buffers, OutputStore, and Broker).
 */
export function createRuntimeCloner(
  sourceUdtNames: WeakMap<PineObject, string>,
  targetUdtNames: WeakMap<PineObject, string>,
): RuntimeCloner {
  const seen = new Map<object, object>();
  const pendingOutputRefs: { copy: OutputRef; originalRecord: PlotRecord | HlineRecord }[] =
    [];

  const cloneAny = <T>(value: T): T => {
    if (value === null || typeof value !== 'object') {
      return value;
    }
    const obj = value as unknown as object;
    const cached = seen.get(obj);
    if (cached !== undefined) {
      return cached as unknown as T;
    }
    if (obj instanceof EnumValue) {
      return value;
    }
    if (obj instanceof Series) {
      // Register placeholder first? Series.clone creates a new Series cleanly.
      const copy = obj.clone((item) => cloneAny(item));
      seen.set(obj, copy);

      return copy as unknown as T;
    }
    if (obj instanceof Tuple) {
      const copy = new Tuple([]);
      seen.set(obj, copy);
      copy.items.push(...obj.items.map((item) => cloneAny(item)));

      return copy as unknown as T;
    }
    if (obj instanceof PineArray) {
      const copy = new PineArray([], obj.elementType);
      seen.set(obj, copy);
      copy.items = obj.items.map((item) => cloneAny(item));

      return copy as unknown as T;
    }
    if (obj instanceof PineMap) {
      const copy = new PineMap(obj.keyType, obj.valueType);
      seen.set(obj, copy);
      for (const [k, v] of obj.entries) {
        copy.entries.set(cloneAny(k), cloneAny(v));
      }

      return copy as unknown as T;
    }
    if (obj instanceof PineMatrix) {
      const copy = new PineMatrix([], obj.elementType);
      seen.set(obj, copy);
      copy.rows = obj.rows.map((row) => row.map((item) => cloneAny(item)));

      return copy as unknown as T;
    }
    if (obj instanceof TableObject) {
      const fields = new Map<string, PineValue>();
      const copy = new TableObject(fields);
      seen.set(obj, copy);
      copy.deleted = obj.deleted;
      for (const [k, v] of obj.fields) {
        fields.set(k, cloneAny(v));
      }
      for (const [k, cell] of obj.cells) {
        copy.cells.set(k, cloneAny(cell));
      }
      for (const merge of obj.merges) {
        copy.merges.push({ ...merge });
      }
      const udt = sourceUdtNames.get(obj);
      if (udt !== undefined) {
        targetUdtNames.set(copy, udt);
      }

      return copy as unknown as T;
    }
    if (obj instanceof OutputRef) {
      const kind = obj.type === 'hline_ref' ? 'hline' : 'plot';
      const resolved =
        (seen.get(obj.record) as PlotRecord | HlineRecord | undefined) ?? obj.record;
      const copy = new OutputRef(kind, resolved);
      seen.set(obj, copy);
      copy.deleted = obj.deleted;
      if (!seen.has(obj.record)) {
        pendingOutputRefs.push({ copy, originalRecord: obj.record });
      }

      return copy as unknown as T;
    }
    if (obj instanceof PineObject) {
      const fields = new Map<string, PineValue>();
      const copy = new PineObject(obj.type, fields);
      seen.set(obj, copy);
      copy.deleted = obj.deleted;
      for (const [k, v] of obj.fields) {
        fields.set(k, cloneAny(v));
      }
      const udt = sourceUdtNames.get(obj);
      if (udt !== undefined) {
        targetUdtNames.set(copy, udt);
      }

      return copy as unknown as T;
    }
    if (Array.isArray(obj)) {
      const copy: unknown[] = [];
      seen.set(obj, copy);
      for (let i = 0; i < obj.length; i++) {
        copy[i] = cloneAny(obj[i]);
      }

      return copy as unknown as T;
    }
    if (obj instanceof Float64Array) {
      const copy = new Float64Array(obj);
      seen.set(obj, copy);

      return copy as unknown as T;
    }
    if (obj instanceof Uint8Array) {
      const copy = new Uint8Array(obj);
      seen.set(obj, copy);

      return copy as unknown as T;
    }
    if (obj instanceof Int32Array) {
      const copy = new Int32Array(obj);
      seen.set(obj, copy);

      return copy as unknown as T;
    }
    if (obj instanceof Map) {
      const copy = new Map();
      seen.set(obj, copy);
      for (const [k, v] of obj.entries()) {
        copy.set(cloneAny(k), cloneAny(v));
      }

      return copy as unknown as T;
    }
    if (obj instanceof Set) {
      const copy = new Set();
      seen.set(obj, copy);
      for (const item of obj.values()) {
        copy.add(cloneAny(item));
      }

      return copy as unknown as T;
    }
    // Plain object or runtime helper class instance (e.g. ta.ts `Buf`).
    const proto = Object.getPrototypeOf(obj) as object | null;
    const copy = Object.create(proto) as Record<string, unknown>;
    seen.set(obj, copy);
    const sourceRecord = obj as Record<string, unknown>;
    for (const key of Object.keys(sourceRecord)) {
      const prop = sourceRecord[key];
      // `ta.ts` Buf.external holds a per-bar closure over Bars; feed() always rebinds it.
      if (
        key === 'external' &&
        prop !== null &&
        typeof prop === 'object' &&
        typeof (prop as { get?: unknown }).get === 'function'
      ) {
        copy[key] = null;
      } else {
        copy[key] = cloneAny(prop);
      }
    }

    return copy as unknown as T;
  };

  const mapSiteKey = (site: object): object => seen.get(site) ?? site;

  const cloneOutputStore = (source: OutputStore, targetBars: number): OutputStore => {
    const out = new OutputStore(targetBars);
    Object.assign(out.limits, source.limits);
    const srcInternal = source as unknown as {
      created: number;
      nextDrawingId: number;
    };
    const dstInternal = out as unknown as {
      created: number;
      nextDrawingId: number;
    };
    dstInternal.created = srcInternal.created;
    dstInternal.nextDrawingId = srcInternal.nextDrawingId;

    for (const [site, rec] of source.plots) {
      const copy: PlotRecord = {
        order: rec.order,
        created: rec.created,
        plot: { ...rec.plot },
        values: resizeFloat64(rec.values, targetBars),
        colors: rec.colors ? resizeNullableArray(rec.colors, targetBars) : null,
      };
      seen.set(rec, copy);
      out.plots.set(mapSiteKey(site), copy);
    }

    for (const [site, rec] of source.hlines) {
      const copy: HlineRecord = {
        order: rec.order,
        created: rec.created,
        hline: { ...rec.hline },
      };
      seen.set(rec, copy);
      out.hlines.set(mapSiteKey(site), copy);
    }

    for (const [site, rec] of source.fills) {
      const copy: FillRecord = {
        order: rec.order,
        created: rec.created,
        a: rec.a
          ? ((seen.get(rec.a) as PlotRecord | HlineRecord | undefined) ?? rec.a)
          : null,
        b: rec.b
          ? ((seen.get(rec.b) as PlotRecord | HlineRecord | undefined) ?? rec.b)
          : null,
        title: rec.title,
        display: rec.display,
        ...(rec.color !== undefined ? { color: rec.color } : {}),
        colors: rec.colors ? resizeNullableArray(rec.colors, targetBars) : null,
        grad: rec.grad
          ? resizeNullableArray(rec.grad, targetBars, (tuple) => [
              tuple[0],
              tuple[1],
              tuple[2],
              tuple[3],
            ])
          : null,
      };
      seen.set(rec, copy);
      out.fills.set(mapSiteKey(site), copy);
    }

    const cloneColorMap = (
      srcMap: Map<object, ColorRecord>,
      dstMap: Map<object, ColorRecord>,
    ) => {
      for (const [site, rec] of srcMap) {
        const copy: ColorRecord = {
          order: rec.order,
          created: rec.created,
          series: {
            ...rec.series,
            colors: resizeNullableArray(rec.series.colors, targetBars),
          },
        };
        seen.set(rec, copy);
        dstMap.set(mapSiteKey(site), copy);
      }
    };
    cloneColorMap(source.bgcolors, out.bgcolors);
    cloneColorMap(source.barcolors, out.barcolors);

    for (const [site, rec] of source.shapes) {
      const s = rec.shape;
      const copy: ShapeRecord = {
        order: rec.order,
        created: rec.created,
        shape: {
          ...s,
          on: resizeUint8(s.on, targetBars),
          texts: s.texts ? resizeNullableArray(s.texts, targetBars) : null,
          colors: s.colors ? resizeNullableArray(s.colors, targetBars) : null,
          ...(s.textcolors !== undefined
            ? {
                textcolors: s.textcolors
                  ? resizeNullableArray(s.textcolors, targetBars)
                  : null,
              }
            : {}),
          values: s.values ? resizeNumberArray(s.values, targetBars) : null,
        },
      };
      seen.set(rec, copy);
      out.shapes.set(mapSiteKey(site), copy);
    }

    for (const [site, rec] of source.candles) {
      const c = rec.candles;
      const copy: CandleRecord = {
        order: rec.order,
        created: rec.created,
        candles: {
          ...c,
          o: resizeFloat64(c.o, targetBars),
          h: resizeFloat64(c.h, targetBars),
          l: resizeFloat64(c.l, targetBars),
          c: resizeFloat64(c.c, targetBars),
          colors: c.colors ? resizeNullableArray(c.colors, targetBars) : null,
          wickcolors: c.wickcolors ? resizeNullableArray(c.wickcolors, targetBars) : null,
          bordercolors: c.bordercolors
            ? resizeNullableArray(c.bordercolors, targetBars)
            : null,
        },
      };
      seen.set(rec, copy);
      out.candles.set(mapSiteKey(site), copy);
    }

    for (const [type, list] of source.drawings) {
      const clonedList: PineObject[] = [];
      for (const item of list) {
        const cloned = cloneAny(item);
        clonedList.push(cloned);
        const id = source.drawingIds.get(item);
        if (id !== undefined) {
          out.drawingIds.set(cloned, id);
        }
      }
      out.drawings.set(type as DrawingType, clonedList);
    }

    for (const alert of source.alerts) {
      out.alerts.push({ ...alert });
    }
    for (const log of source.logs) {
      out.logs.push({ ...log });
    }

    for (const { copy, originalRecord } of pendingOutputRefs) {
      const mapped = seen.get(originalRecord) as PlotRecord | HlineRecord | undefined;
      if (mapped) {
        (copy as unknown as { record: PlotRecord | HlineRecord }).record = mapped;
      }
    }
    pendingOutputRefs.length = 0;

    return out;
  };

  const cloneBroker = (source: Broker, nextBars: Bars): Broker => {
    const copy = new Broker(nextBars, { ...source.options });
    const src = source as unknown as Record<string, unknown>;
    const dst = copy as unknown as Record<string, unknown>;

    const openMap = new Map<object, object>();
    for (const trade of source.open) {
      const clonedTrade = { ...trade };
      openMap.set(trade, clonedTrade);
      copy.open.push(clonedTrade);
    }
    for (const trade of source.closed) {
      copy.closed.push({ ...trade });
    }
    dst.pending = (src.pending as object[]).map((order) => ({ ...order }));
    const exitsCopy = new Map<string, unknown>();
    for (const [id, exit] of src.exits as Map<
      string,
      Record<string, unknown> & { attached: Set<object>; done: Set<object> }
    >) {
      const attached = new Set<object>();
      for (const trade of exit.attached) {
        attached.add(openMap.get(trade) ?? trade);
      }
      const done = new Set<object>();
      for (const trade of exit.done) {
        done.add(openMap.get(trade) ?? trade);
      }
      exitsCopy.set(id, { ...exit, attached, done });
    }
    dst.exits = exitsCopy;
    dst.sequence = src.sequence;
    dst.orderNumber = src.orderNumber;
    dst.allowed = src.allowed;
    copy.netProfit = source.netProfit;
    copy.grossProfit = source.grossProfit;
    copy.grossLoss = source.grossLoss;
    copy.maxDrawdown = source.maxDrawdown;
    copy.maxRunup = source.maxRunup;
    dst.peakEquity = src.peakEquity;
    dst.troughEquity = src.troughEquity;
    copy.maxContracts = { ...source.maxContracts };
    copy.bar = source.bar;

    return copy;
  };

  return {
    seen,
    cloneAny,
    cloneOutputStore,
    cloneBroker,
  };
}
