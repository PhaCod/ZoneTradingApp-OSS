import type { JsonObject, JsonValue } from '../../../shared/types/json.ts';

export interface PineBars {
  t: number[];
  o: number[];
  h: number[];
  l: number[];
  c: number[];
  v: number[];
}

export interface PineDataset extends PineBars {
  srcSec?: number;
}

export interface PineMeta {
  ticker: string;
  tickerid?: string;
  tfSeconds: number;
  timezone?: string;
  /** syminfo.currency / syminfo.basecurrency; inferred from FX/crypto tickers when absent. */
  currency?: string;
  basecurrency?: string;
  mintick?: number;
  chartBg?: string;
  chartFg?: string;
  now?: number;
  /** When true, timenow returns the simulated replay bar timestamp instead of wall-clock time. */
  replay?: boolean;
  visibleLeft?: number;
  visibleRight?: number;
}

export interface PineInput {
  id: string;
  kind: string;
  title: string;
  defval?: JsonValue;
  sourceName?: string;
  group?: string;
  tooltip?: string;
  min?: number;
  max?: number;
  step?: number;
  options?: JsonValue[];
}

export interface PineDeclaration {
  kind: 'indicator' | 'strategy' | 'library';
  title: string;
  shorttitle?: string;
  overlay: boolean;
  behind_chart?: boolean;
  precision?: number;
}

export interface PineDiagnostic {
  message: string;
  line?: number | null;
  bar?: number | null;
}

export interface PinePlot {
  id: number;
  title: string;
  style: string;
  color: string;
  linewidth: number;
  offset: number;
  histbase: number;
  display: string;
  overlay?: boolean;
  values: Float64Array;
  colors: (string | null)[] | null;
  trackprice?: boolean;
  /** Bars drawn back from the last bar (plot show_last). */
  showLast?: number;
  /** v6 plot linestyle: solid, dashed or dotted. */
  linestyle?: string;
}

/** bgcolor()/barcolor() series with their offset, show_last and display arguments. */
export interface PineColorSeries {
  colors: (string | null)[] | null;
  offset?: number;
  showLast?: number;
  display?: string;
}

export interface PineHline {
  id: number;
  kind: 'hline';
  title: string;
  price: number;
  color: string;
  linewidth: number;
  linestyle: string;
  display: string;
}

export interface PineReference {
  plot?: number;
  hline?: number;
}

export interface PineFill {
  a: PineReference | null;
  b: PineReference | null;
  display: string;
  color?: string;
  colors: (string | null)[] | null;
  grad: (readonly [string, string, number, number] | null)[] | null;
}

export interface PineShape {
  kind: string;
  style: string;
  title: string;
  location: string;
  char?: string;
  color: string;
  textcolor?: string;
  colorup?: string;
  colordown?: string;
  offset: number;
  display: string;
  on: Uint8Array;
  texts: (string | null)[] | null;
  colors: (string | null)[] | null;
  /** Per-bar text colours (present when any was given). */
  textcolors?: (string | null)[] | null;
  size?: string | number;
  values: number[] | null;
  showLast?: number;
}

export interface PineCandles {
  kind: string;
  title: string;
  display: string;
  o: Float64Array;
  h: Float64Array;
  l: Float64Array;
  c: Float64Array;
  colors: (string | null)[] | null;
  wickcolors: (string | null)[] | null;
  bordercolors: (string | null)[] | null;
  showLast?: number;
}

export interface PineOutputs {
  from: number;
  n: number;
  decl: PineDeclaration;
  plots: PinePlot[];
  hlines: PineHline[];
  fills: PineFill[];
  bgcolors: PineColorSeries[];
  barcolors: PineColorSeries[];
  shapes: PineShape[];
  candles: PineCandles[];
  drawings: unknown;
  alerts: { key: string; msg: string; time: number; confirmed: boolean }[];
  logs: { level: string; msg: string; bar: number }[];
  strategy?: {
    summary: JsonObject;
    trades: JsonObject[];
    /** Trades still open at the last bar, with their entry fills. */
    open?: JsonObject[];
    report?: JsonObject;
  };
}

export interface PineNeed {
  key: string;
  symbol: string;
  sec: number;
  tf: string;
  kind?: string;
  n?: number;
}

export interface PineResult {
  ok: boolean;
  errors?: PineDiagnostic[];
  warnings?: PineDiagnostic[];
  /** Set when the source used legacy (versionless/v1–v4) syntax upgraded for execution. */
  legacyVersion?: number;
  decl?: PineDeclaration;
  inputs?: PineInput[];
  outputs?: PineOutputs;
  needs?: PineNeed[];
}

export interface PineRequest {
  rid: number;
  /**
   * compile: syntax/semantics only. run: chart execution. validate: compile, then one
   * bounded run on the supplied bars that also fails when nothing visible is produced.
   */
  type: 'compile' | 'run' | 'validate';
  source: string;
  inputs?: JsonObject;
  bars?: PineBars;
  meta?: PineMeta;
  datasets?: Record<string, PineDataset | null>;
  lastForming?: boolean;
}

export interface PineScript {
  readonly deferLast: boolean;
  realtimeBroker(index: number): void;
  rt: {
    bars: PineBars;
    needs?: Map<string, PineNeed>;
    warnings?: Map<string, PineDiagnostic>;
  };
  out: { decl: PineDeclaration };
  inputs: PineInput[];
  runAll(lastForming: boolean): void;
  runBar(index: number, forming: boolean): void;
  exportOutputs(from: number): PineOutputs;
}
