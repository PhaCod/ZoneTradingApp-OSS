// ZoneTrading Pine runtime: shared runtime contracts (independent implementation).
import type { Broker } from './broker.ts';
import type { SourceSpan } from '../diagnostics.ts';
import type { PineVersion } from '../syntax/ast.ts';
import type { JsonValue } from '../../../../shared/types/json.ts';
import type { PineInput } from '../../runtime/types.ts';
import type { OutputStore } from './output-store.ts';
import { NA, type PineValue } from './values.ts';

/** History buffer of one variable, parameter or expression. */
export class Series {
  private values: PineValue[] = [];
  private dropped = 0;
  private readonly limit: number;

  constructor(limit = 5000) {
    this.limit = limit;
  }

  push(value: PineValue) {
    this.values.push(value);
    if (this.values.length > this.limit * 2) {
      const extra = this.values.length - this.limit;
      this.values.splice(0, extra);
      this.dropped += extra;
    }
  }

  set(value: PineValue) {
    if (!this.values.length) {
      this.values.push(value);

      return;
    }
    this.values[this.values.length - 1] = value;
  }

  get length() {
    return this.values.length + this.dropped;
  }

  /** Deep copy of this series buffer for incremental checkpointing. */
  clone(cloneValue: (value: PineValue) => PineValue): Series {
    const copy = new Series(this.limit);
    copy.dropped = this.dropped;
    copy.values = this.values.map(cloneValue);

    return copy;
  }

  /** Value `offset` executions ago; na before the first one. */
  get(offset = 0): PineValue {
    const index = this.values.length - 1 - Math.trunc(offset);
    if (offset < 0 || index < 0) {
      return this.naLike();
    }

    return this.values[index]!;
  }

  private naLike(): PineValue {
    const sample = this.values.find((value) => value !== null && !Number.isNaN(value));

    return typeof sample === 'number' ? NA : null;
  }
}

export class PineRuntimeError extends Error {
  readonly span?: SourceSpan;

  constructor(message: string, span?: SourceSpan) {
    super(message);
    this.span = span;
  }
}

export interface Bars {
  /** Bar open time in milliseconds. */
  t: number[];
  o: number[];
  h: number[];
  l: number[];
  c: number[];
  v: number[];
}

export interface RunMeta {
  ticker: string;
  tickerid?: string;
  tfSeconds: number;
  timezone?: string;
  mintick?: number;
  currency?: string;
  basecurrency?: string;
  now?: number;
  /** When true, timenow returns the simulated replay cursor timestamp instead of wall-clock time. */
  replay?: boolean;
  /** The last bar is still forming (realtime); otherwise every bar is confirmed history. */
  lastBarRealtime?: boolean;
  /** Chart timeframe when the script runs on its declaration's timeframe. */
  mainTfSeconds?: number;
  chartBg?: string;
  chartFg?: string;
  /** Visible range in milliseconds. */
  visibleLeft?: number;
  visibleRight?: number;
}

/** What a built-in function sees about its call. */
export interface CallContext {
  readonly rt: RuntimeApi;
  readonly span: SourceSpan;
  /** Per call-site, per function-instance persistent state. */
  state<T>(init: () => T): T;
  /** Unique identity of this call site within the current instance. */
  readonly site: object;
  /** History of the argument at `index` when it is a series with its own history. */
  history?(index: number): SourceHistory | null;
  /** Source-order position of the call, used to order outputs. */
  readonly order: number;
  /** The call's syntax node (stable across function instances). */
  readonly node: object;
  /** Name of the argument at `index` when it is a bare identifier (`close`, `src`). */
  argIdentifier(index: number): string | null;
  /** Arguments passed by name (including ones no parameter matched). */
  readonly named: Readonly<Record<string, PineValue>>;
  /** Number of leading arguments passed by position (method receivers included). */
  readonly positional?: number;
}

/** Read-only view of a series' past values, newest at offset 0. */
export interface SourceHistory {
  /** Number of values available. */
  size: number;
  get(offset: number): number;
}

export interface RuntimeApi {
  readonly version: PineVersion;
  readonly bars: Bars;
  readonly meta: RunMeta;
  bar: number;
  readonly out: OutputStore;
  error(message: string, span?: SourceSpan): never;
  /**
   * Registers an input descriptor (once per input call) and returns the saved value
   * for it, if any. The id is `kind:title:ordinal`, as saved instances expect.
   */
  input(ctx: CallContext, descriptor: Omit<PineInput, 'id'>): JsonValue | undefined;
  enumValue(enumName: string, name: string): PineValue | undefined;
  enumNames(enumName: string): string[];
  /**
   * Bars of another symbol at the chart timeframe: undefined while the host has not
   * supplied them yet (the request becomes a need), null when unavailable.
   */
  dataset(symbol: string): Bars | null | undefined;
  /** One legend warning per key. */
  warn(key: string, message: string): void;
  /** The broker emulator of a strategy() script, null for indicators. */
  strategy: Broker | null;
}

export interface Builtin {
  /** Parameter names used to bind named arguments. */
  params: string[];
  call(ctx: CallContext, args: PineValue[]): PineValue;
}

export type BuiltinTable = Record<string, Builtin>;

export function fn(params: string, call: Builtin['call']): Builtin {
  return { params: params ? params.split(',').map((item) => item.trim()) : [], call };
}
