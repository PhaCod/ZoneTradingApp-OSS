// ZoneTrading Pine runtime: bar-by-bar tree-walking interpreter (independent
// implementation; see docs/architecture/pine-compiler.md).
//
// The script body runs once per bar. Every user-function call site owns an
// Instance holding its variables' history, `var` state and the state of the
// built-ins it calls, so `ta.ema()` inside a function called from two places keeps
// two independent averages, as in Pine.
import type { JsonObject, JsonValue } from '../../../../shared/types/json.ts';
import type {
  PineDeclaration,
  PineInput,
  PineNeed,
  PineOutputs,
} from '../../runtime/types.ts';
import {
  barsPrefixEqual,
  canonicalInputsKey,
  canonicalMetaKey,
  createRuntimeCloner,
  sliceBarsPrefix,
  type IncrementalCheckpoint,
  type IncrementalStats,
  type RuntimeCloner,
} from '../../runtime/incremental-cache.ts';
import type { PineDiagnostic, SourceSpan } from '../diagnostics.ts';
import { compilePine } from '../index.ts';
import type {
  Block,
  CallExpression,
  EnumDeclaration,
  Expression,
  FunctionDeclaration,
  HistoryExpression,
  PineVersion,
  Script,
  Statement,
  TypeDeclaration,
  TypeRef,
} from '../syntax/ast.ts';
import {
  PineRuntimeError,
  Series,
  type Bars,
  type Builtin,
  type BuiltinTable,
  type CallContext,
  type RunMeta,
  type RuntimeApi,
  type SourceHistory,
} from './core.ts';
import { collectionsLibrary, MAX_ELEMENTS, methodNamespace } from './lib/collections.ts';
import { drawingAccessor, drawingsLibrary } from './lib/drawings.ts';
import {
  constantValue,
  environmentLibrary,
  V4_FUNCTIONS,
  V4_VARIABLES,
} from './lib/environment.ts';
import {
  colorConstants,
  generalLibrary,
  mathConstants,
  timeframePeriod,
} from './lib/general.ts';
import { outputsLibrary } from './lib/outputs.ts';
import { nativeFunction, toPineValue } from '../native.ts';
import { isAvailableLibrary } from '../semantics/analyzer.ts';
import { Broker } from './broker.ts';
import { STRATEGY_VARIABLES, strategyLibrary, strategyVariable } from './lib/strategy.ts';
import { taLibrary, taVariables } from './lib/ta.ts';
import { OutputStore, type DrawingType } from './output-store.ts';
import {
  aggregateBars,
  alignBars,
  heikinAshi,
  parseTimeframe,
  securityNeed,
  splitTicker,
  type Alignment,
  type SecurityTarget,
} from './security.ts';
import { securitySlice } from './slice.ts';
import { annotateIntegerDivision } from './typing.ts';
import {
  EnumValue,
  formatColor,
  isNa,
  NA,
  num,
  parseColor,
  PineArray,
  PineMap,
  PineMatrix,
  PineObject,
  str,
  truthy,
  Tuple,
  type PineValue,
} from './values.ts';

export interface RunOptions {
  /** Bars with open times in milliseconds. */
  bars: Bars;
  meta: RunMeta;
  /** Saved input values keyed by input id (`int:Length:0`). */
  inputs?: JsonObject;
  /** Other-symbol/timeframe bars from earlier rounds, keyed by PineNeed.key; null = unavailable. */
  datasets?: Record<string, Bars | null>;
  /** Wall-clock budget for the whole run. */
  timeoutMs?: number;
  /** Loop iterations allowed per bar. */
  maxLoopIterations?: number;
}

export interface RunError {
  message: string;
  line: number;
  column: number;
  bar: number;
}

export interface RunResult {
  ok: boolean;
  version: PineVersion | null;
  diagnostics: PineDiagnostic[];
  errors: RunError[];
  /** Renderer outputs (times in milliseconds); null when the script did not compile. */
  outputs: PineOutputs | null;
  decl: PineDeclaration | null;
  /** All declaration arguments, including timeframe/timeframe_gaps and limits. */
  declarationOptions: Record<string, JsonValue>;
  inputs: PineInput[];
  /** request.security data still to load before the results are complete. */
  needs: PineNeed[];
  /** Runtime legend warnings (missing currency data and similar). */
  warnings: { message: string; line: number | null }[];
}

export interface IncrementalRunResult extends RunResult {
  incremental?: IncrementalStats;
}

// ---------- runtime state ----------

class Instance {
  readonly slots = new Map<object, unknown>();
  /** Call path from the script root; identical between the chart run and security runs. */
  readonly path: string;

  constructor(path = '') {
    this.path = path;
  }
}

function slot<T>(instance: Instance, key: object, init: () => T): T {
  let value = instance.slots.get(key) as T | undefined;
  if (value === undefined) {
    value = init();
    instance.slots.set(key, value);
  }

  return value;
}

class Scope {
  /** Created on the first declaration; most block scopes declare nothing. */
  private vars: Map<string, Series> | null = null;
  readonly parent: Scope | null;
  /** Names any user code declares; other names never need a scope walk. */
  readonly declared: ReadonlySet<string>;

  constructor(parent: Scope | null, declared?: ReadonlySet<string>) {
    this.parent = parent;
    this.declared = declared ?? parent?.declared ?? new Set();
  }

  set(name: string, series: Series) {
    (this.vars ??= new Map()).set(name, series);
  }

  lookup(name: string): Series | undefined {
    if (!this.declared.has(name)) {
      return undefined;
    }
    const own = this.vars?.get(name);
    if (own) {
      return own;
    }
    for (let scope = this.parent; scope; scope = scope.parent) {
      const series = scope.vars?.get(name);
      if (series) {
        return series;
      }
    }

    return undefined;
  }

  clone(cloner: RuntimeCloner): Scope {
    const copy = new Scope(this.parent ? this.parent.clone(cloner) : null, this.declared);
    if (this.vars) {
      copy.vars = new Map();
      for (const [name, series] of this.vars) {
        copy.vars.set(name, cloner.cloneAny(series));
      }
    }

    return copy;
  }
}

interface Frame {
  instance: Instance;
  scope: Scope;
}

const BREAK = Symbol('break');
const CONTINUE = Symbol('continue');

class Runtime implements RuntimeApi {
  readonly version: PineVersion;
  readonly bars: Bars;
  readonly meta: RunMeta;
  readonly out: OutputStore;
  readonly saved: JsonObject;
  readonly inputList = new Map<string, PineInput>();
  bar = 0;
  span?: SourceSpan;
  enums = new Map<string, Map<string, EnumValue>>();
  strategy: Broker | null = null;
  readonly warnings = new Map<string, { message: string; line: number | null }>();
  /** Supplied by the interpreter: dataset lookup that records missing data as a need. */
  datasetLookup: (symbol: string) => Bars | null | undefined = () => null;
  inputOrdinals = new WeakMap<object, number>();

  constructor(
    version: PineVersion,
    bars: Bars,
    meta: RunMeta,
    saved: JsonObject,
    out?: OutputStore,
  ) {
    this.version = version;
    this.bars = bars;
    this.meta = meta;
    this.saved = saved;
    this.out = out ?? new OutputStore(bars.t.length);
  }

  error(message: string, span?: SourceSpan): never {
    throw new PineRuntimeError(message, span ?? this.span);
  }

  input(ctx: CallContext, descriptor: Omit<PineInput, 'id'>): JsonValue | undefined {
    const ordinal = this.inputOrdinals.get(ctx.node) ?? this.inputList.size;
    const id = `${descriptor.kind}:${descriptor.title || 'input'}:${ordinal}`;
    if (!this.inputList.has(id)) {
      this.inputList.set(id, { id, ...descriptor });
    }

    return this.saved[id];
  }

  enumValue(enumName: string, name: string): PineValue | undefined {
    return this.enums.get(enumName)?.get(name);
  }

  dataset(symbol: string): Bars | null | undefined {
    return this.datasetLookup(symbol);
  }

  warn(key: string, message: string) {
    if (!this.warnings.has(key)) {
      this.warnings.set(key, { message, line: this.span?.line ?? null });
    }
  }

  enumNames(enumName: string): string[] {
    return [...(this.enums.get(enumName)?.keys() ?? [])];
  }
}

const SECURITY_PARAMS = [
  'symbol',
  'timeframe',
  'expression',
  'gaps',
  'lookahead',
  'ignore_invalid_symbol',
  'currency',
  'calc_bars_count',
];
const LOWER_TF_PARAMS = [
  'symbol',
  'timeframe',
  'expression',
  'ignore_invalid_symbol',
  'currency',
  'ignore_invalid_timeframe',
  'calc_bars_count',
];
const DECLARATIONS = new Set(['indicator', 'study', 'strategy', 'library']);
const NUMERIC_TYPES = new Set(['int', 'float']);
const PRICE_KEYS = { open: 'o', high: 'h', low: 'l', close: 'c', volume: 'v' } as const;
const DRAWING_LIMITS: Record<string, DrawingType> = {
  max_labels_count: 'label',
  max_lines_count: 'line',
  max_boxes_count: 'box',
  max_polylines_count: 'polyline',
};

/** Static facts shared by the chart run and its request.security runs. */
interface Analysis {
  script: Script;
  /** Source-order position of every call expression. */
  orders: WeakMap<object, number>;
  /** Ordinal of every input call. */
  inputs: WeakMap<object, number>;
  integerDivision: WeakSet<object>;
  /** Every variable, parameter and loop name declared anywhere in the script. */
  declared: Set<string>;
  /** How often each name is declared (variables, parameters, loop names). */
  declarationCounts: Map<string, number>;
  /** Names that are targets of :=, +=… anywhere. */
  assigned: Set<string>;
  /** Statements a request.security context executes (computed on first use). */
  securityBody?: Statement[];
}

/** A request.security run: the whole script on another symbol/timeframe. */
interface SecurityRun {
  target: SecurityTarget;
  bars: Bars;
  /** Values of each security call (by call path) per requested bar. */
  records: Map<string, PineValue[]>;
  alignments: Map<string, Alignment>;
}

// ---------- interpreter ----------

type CallTarget =
  | { kind: 'security'; lower: boolean }
  | { kind: 'user'; declarations: FunctionDeclaration[] }
  | { kind: 'type'; type: TypeDeclaration; member: string }
  | { kind: 'builtin'; builtin: Builtin }
  | { kind: 'missing' };

interface BuiltinSlot {
  site: object;
  state: unknown;
  order: number;
}

/** Namespaces whose members are run-wide constants. */
const CONSTANT_NAMESPACES = new Set([
  'color',
  'shape',
  'location',
  'size',
  'position',
  'text',
  'font',
  'display',
  'xloc',
  'yloc',
  'extend',
  'format',
  'plot',
  'hline',
  'line',
  'label',
  'currency',
  'dayofweek',
  'scale',
  'order',
  'alert',
  'barmerge',
  'math',
  'syminfo',
  'adjustment',
]);

/** Built-ins without state or side effects (input.source reads a series). */
function isPureBuiltin(name: string): boolean {
  if (name.startsWith('input.')) {
    return name !== 'input.source';
  }
  if (name.startsWith('math.')) {
    return name !== 'math.random';
  }

  return (
    name.startsWith('str.') ||
    name === 'color.new' ||
    name === 'color.rgb' ||
    name === 'color.r' ||
    name === 'color.g' ||
    name === 'color.b' ||
    name === 'color.t' ||
    name === 'timeframe.in_seconds' ||
    name === 'timeframe.from_seconds' ||
    name === 'nz' ||
    name === 'int' ||
    name === 'float'
  );
}

const NO_NAMED: Record<string, PineValue> = Object.freeze({}) as Record<
  string,
  PineValue
>;
const NO_SOURCES: Expression[] = [];
const DEFAULT_SPAN: SourceSpan = { line: 1, column: 1, endLine: 1, endColumn: 1 };

/** The CallContext of one built-in call (a class: no closures per call). */
class BuiltinContext implements CallContext {
  readonly rt: RuntimeApi;
  readonly site: object;
  readonly order: number;
  readonly node: object;
  readonly span: SourceSpan;
  readonly named: Readonly<Record<string, PineValue>>;
  readonly positional: number;
  private readonly interpreter: Interpreter;
  private readonly record: BuiltinSlot;
  private readonly frame: Frame;
  private readonly sources: Expression[];

  constructor(
    interpreter: Interpreter,
    record: BuiltinSlot,
    node: object,
    frame: Frame,
    span: SourceSpan,
    sources: Expression[],
    named: Readonly<Record<string, PineValue>>,
    positional: number,
  ) {
    this.interpreter = interpreter;
    this.record = record;
    this.node = node;
    this.frame = frame;
    this.span = span;
    this.sources = sources;
    this.named = named;
    this.positional = positional;
    this.rt = interpreter.rt;
    this.site = record.site;
    this.order = record.order;
  }

  state<T>(init: () => T): T {
    if (this.record.state === undefined) {
      this.record.state = init();
    }

    return this.record.state as T;
  }

  history(index: number): SourceHistory | null {
    return this.interpreter.argumentHistory(this.sources[index], this.frame);
  }

  argIdentifier(index: number): string | null {
    const source = this.sources[index];

    return source?.kind === 'identifier' ? source.name : null;
  }
}

interface InterpreterSnapshot {
  root: Instance;
  globals: Scope;
  out: OutputStore;
  strategy: Broker | null;
  declaration: { kind: string; options: Record<string, PineValue> } | null;
  inputList: Map<string, PineInput>;
  warnings: Map<string, { message: string; line: number | null }>;
  udtNames: WeakMap<PineObject, string>;
}

function cloneInstance(source: Instance, cloner: RuntimeCloner): Instance {
  const copy = new Instance(source.path);
  cloner.seen.set(source, copy);
  for (const [astKey, slotValue] of source.slots) {
    if (slotValue instanceof Map) {
      const mapCopy = new Map<unknown, unknown>();
      for (const [decl, child] of slotValue.entries()) {
        mapCopy.set(
          decl,
          child instanceof Instance
            ? cloneInstance(child, cloner)
            : cloner.cloneAny(child),
        );
      }
      copy.slots.set(astKey, mapCopy);
    } else if (
      slotValue !== null &&
      typeof slotValue === 'object' &&
      'site' in slotValue &&
      'order' in slotValue &&
      'state' in slotValue
    ) {
      const builtin = slotValue as BuiltinSlot;
      let nextSite = builtin.site;
      if (builtin.site !== astKey) {
        const existingSite = cloner.seen.get(builtin.site);
        if (existingSite) {
          nextSite = existingSite;
        } else {
          nextSite = {};
          cloner.seen.set(builtin.site, nextSite);
        }
      }
      copy.slots.set(astKey, {
        site: nextSite,
        state: cloner.cloneAny(builtin.state),
        order: builtin.order,
      } satisfies BuiltinSlot);
    } else {
      copy.slots.set(astKey, cloner.cloneAny(slotValue));
    }
  }

  return copy;
}

class Interpreter {
  readonly rt: Runtime;
  private readonly script: Script;
  private readonly analysis: Analysis;
  private readonly options: RunOptions;
  private readonly library: BuiltinTable;
  private readonly taVars = taVariables();
  /** Built-in resolution by name (null = not a built-in). */
  private readonly resolved = new Map<string, Builtin | null>();
  private readonly callable = new Map<string, boolean>();
  private readonly dispatch = new Map<string, CallTarget>();
  private readonly constants = new WeakMap<CallExpression, { value: PineValue }>();
  private readonly constantCalls = new WeakMap<CallExpression, boolean>();
  private constantNameSet: Set<string> | null = null;
  private readonly layouts = new WeakMap<
    CallExpression,
    { sources: Expression[]; positional: number }
  >();
  private readonly dotted = new WeakMap<
    Expression,
    { root: string; name: string } | null
  >();
  private readonly integerDivision: WeakSet<object>;
  /** Set when this interpreter is itself a request.security run. */
  private readonly security: SecurityRun | null;
  private readonly securityRuns = new Map<string, SecurityRun | null>();
  readonly needs = new Map<string, PineNeed>();
  private readonly functions = new Map<string, FunctionDeclaration[]>();
  private readonly methods = new Map<string, FunctionDeclaration[]>();
  private readonly types = new Map<string, TypeDeclaration>();
  private readonly enums = new Map<string, Map<string, EnumValue>>();
  private readonly imports = new Set<string>();
  private readonly taAliases = new Set<string>();
  private udtNames = new WeakMap<PineObject, string>();
  private root = new Instance();
  private globals: Scope;
  private iterations = 0;
  private readonly maxIterations: number;
  /** Bars strictly below this index are monitored for tail-dependent globals. */
  checkpointLimit = -1;
  private tailDependentBeforeCheckpoint = false;
  private usedNativeBeforeCheckpoint = false;
  declaration: { kind: string; options: Record<string, PineValue> } | null = null;

  constructor(
    analysis: Analysis,
    options: RunOptions,
    bars: Bars = options.bars,
    meta: RunMeta = options.meta,
    security: SecurityRun | null = null,
    out?: OutputStore,
  ) {
    this.analysis = analysis;
    this.options = options;
    this.script = analysis.script;
    this.security = security;
    this.rt = new Runtime(this.script.version, bars, meta, options.inputs ?? {}, out);
    this.rt.enums = this.enums;
    this.rt.datasetLookup = (symbol) => this.chartFrameDataset(symbol);
    this.rt.inputOrdinals = analysis.inputs;
    this.integerDivision = analysis.integerDivision;
    this.globals = new Scope(null, analysis.declared);
    this.maxIterations = options.maxLoopIterations ?? 500_000;
    this.library = {
      ...generalLibrary,
      ...taLibrary,
      ...collectionsLibrary,
      ...outputsLibrary,
      ...drawingsLibrary,
      ...strategyLibrary,
      ...environmentLibrary,
    };
    for (const statement of this.script.body) {
      this.register(statement);
    }
  }

  canCheckpoint(): boolean {
    return (
      !this.security &&
      this.securityRuns.size === 0 &&
      this.needs.size === 0 &&
      !this.tailDependentBeforeCheckpoint &&
      !this.usedNativeBeforeCheckpoint
    );
  }

  captureSnapshot(targetBars: number): InterpreterSnapshot {
    const nextUdtNames = new WeakMap<PineObject, string>();
    const cloner = createRuntimeCloner(this.udtNames, nextUdtNames);
    const root = cloneInstance(this.root, cloner);
    const globals = this.globals.clone(cloner);
    const out = cloner.cloneOutputStore(this.rt.out, targetBars);
    const strategy = this.rt.strategy
      ? cloner.cloneBroker(this.rt.strategy, this.rt.bars)
      : null;
    const declaration = this.declaration
      ? {
          kind: this.declaration.kind,
          options: cloner.cloneAny(this.declaration.options),
        }
      : null;
    const inputList = new Map(this.rt.inputList);
    const warnings = new Map(
      [...this.rt.warnings.entries()].map(([k, v]) => [k, { ...v }]),
    );

    return {
      root,
      globals,
      out,
      strategy,
      declaration,
      inputList,
      warnings,
      udtNames: nextUdtNames,
    };
  }

  static fromSnapshot(
    analysis: Analysis,
    options: RunOptions,
    snapshot: InterpreterSnapshot,
  ): Interpreter {
    const nextUdtNames = new WeakMap<PineObject, string>();
    const cloner = createRuntimeCloner(snapshot.udtNames, nextUdtNames);
    const root = cloneInstance(snapshot.root, cloner);
    const globals = snapshot.globals.clone(cloner);
    const out = cloner.cloneOutputStore(snapshot.out, options.bars.t.length);
    const interpreter = new Interpreter(
      analysis,
      options,
      options.bars,
      options.meta,
      null,
      out,
    );
    interpreter.root = root;
    interpreter.globals = globals;
    interpreter.udtNames = nextUdtNames;
    interpreter.declaration = snapshot.declaration
      ? {
          kind: snapshot.declaration.kind,
          options: cloner.cloneAny(snapshot.declaration.options),
        }
      : null;
    interpreter.rt.strategy = snapshot.strategy
      ? cloner.cloneBroker(snapshot.strategy, options.bars)
      : null;
    for (const [key, value] of snapshot.inputList) {
      interpreter.rt.inputList.set(key, value);
    }
    for (const [key, value] of snapshot.warnings) {
      interpreter.rt.warnings.set(key, { ...value });
    }

    return interpreter;
  }

  private register(statement: Statement) {
    switch (statement.kind) {
      case 'function': {
        const table = statement.isMethod ? this.methods : this.functions;
        table.set(statement.name, [...(table.get(statement.name) ?? []), statement]);
        break;
      }
      case 'type':
        this.types.set(statement.name, statement);
        break;
      case 'enum':
        this.registerEnum(statement);
        break;
      case 'import':
        this.imports.add(statement.alias);
        if (isAvailableLibrary(statement.path)) {
          this.taAliases.add(statement.alias);
        }
        break;
      default:
        break;
    }
  }

  private registerEnum(statement: EnumDeclaration) {
    this.enums.set(
      statement.name,
      new Map(
        statement.fields.map((field) => [
          field.name,
          new EnumValue(statement.name, field.name, field.title ?? field.name),
        ]),
      ),
    );
  }

  /** The statements this interpreter runs on every bar. */
  private get body(): Statement[] {
    if (!this.security) {
      return this.script.body;
    }
    if (!this.analysis.securityBody) {
      const kept = securitySlice(this.script);
      this.analysis.securityBody = kept
        ? this.script.body.filter((statement) => kept.has(statement))
        : this.script.body;
    }

    return this.analysis.securityBody;
  }

  runBar(bar: number) {
    this.rt.bar = bar;
    this.iterations = 0;
    this.rt.strategy?.beforeBar(bar);
    const frame: Frame = { instance: this.root, scope: this.globals };
    for (const statement of this.body) {
      this.statement(statement, frame);
    }
    this.rt.strategy?.afterBar(bar);
  }

  /** Runs bars `[fromBar, toBarExclusive)`; returns the first runtime error. */
  runRange(fromBar: number, toBarExclusive: number, deadline: number): RunError | null {
    const end = Math.min(toBarExclusive, this.rt.bars.t.length);
    for (let bar = fromBar; bar < end; bar++) {
      try {
        this.runBar(bar);
      } catch (error) {
        const span = error instanceof PineRuntimeError ? error.span : this.rt.span;
        const message =
          error instanceof PineRuntimeError
            ? error.message
            : error === BREAK || error === CONTINUE
              ? 'break/continue outside of a loop'
              : error instanceof RangeError
                ? 'Script is too deeply nested'
                : `Internal error: ${error instanceof Error ? error.message : String(error)}`;

        return { message, line: span?.line ?? 1, column: span?.column ?? 1, bar };
      }
      if (performance.now() > deadline) {
        return {
          message: 'Script execution took too long',
          line: 1,
          column: 1,
          bar,
        };
      }
    }

    return null;
  }

  /** Runs every bar; returns the first runtime error, which stops the script. */
  runAll(deadline: number): RunError | null {
    return this.runRange(0, this.rt.bars.t.length, deadline);
  }

  // ---------- request.security ----------

  private requestSecurity(
    expression: CallExpression,
    frame: Frame,
    lower: boolean,
  ): PineValue {
    const params = lower ? LOWER_TF_PARAMS : SECURITY_PARAMS;
    const nodes: (Expression | undefined)[] = [];
    let position = 0;
    for (const argument of expression.args) {
      if (argument.name) {
        const at = params.indexOf(argument.name);
        if (at >= 0) {
          nodes[at] = argument.value;
        }
      } else {
        nodes[position] = argument.value;
        position += 1;
      }
    }
    const valueNode = nodes[2];
    if (!valueNode) {
      return this.rt.error(
        'request.security: the expression argument is required',
        expression.span,
      );
    }
    const argument = (index: number) =>
      nodes[index] ? this.evaluate(nodes[index]!, frame) : undefined;
    const tickerValue = argument(0);
    const timeframeValue = argument(1);
    const gaps = !lower && argument(3) === 'barmerge.gaps_on';
    const lookahead = !lower && argument(4) === 'barmerge.lookahead_on';
    const { meta } = this.rt;
    const current = meta.tickerid ?? meta.ticker;
    const ticker = typeof tickerValue === 'string' && tickerValue ? tickerValue : current;
    let timeframe;
    try {
      timeframe = parseTimeframe(str(timeframeValue), meta.tfSeconds);
    } catch (error) {
      return this.rt.error(
        `request.security: ${(error as Error).message}`,
        expression.span,
      );
    }
    const { symbol, modifier } = splitTicker(ticker);
    const sameSymbol = ticker === current || (!modifier && symbol === meta.ticker);
    const sameFrame =
      !timeframe || (timeframe.kind === 'sec' && timeframe.sec === meta.tfSeconds);
    const path = `${frame.instance.path}#${this.analysis.orders.get(expression) ?? 0}`;
    // A tuple expression gives a tuple of values (or, for lower timeframes, of arrays).
    const width = valueNode.kind === 'tuple' ? valueNode.items.length : 0;
    const collect = (items: PineValue[]): PineValue => {
      const size =
        width ||
        (items.find((item) => item instanceof Tuple) as Tuple | undefined)?.items.length;
      if (!size) {
        return new PineArray(items.map((value) => value ?? NA));
      }

      return new Tuple(
        Array.from(
          { length: size },
          (_, column) =>
            new PineArray(
              items.map((item) =>
                item instanceof Tuple ? (item.items[column] ?? NA) : NA,
              ),
            ),
        ),
      );
    };
    const empty = () =>
      lower
        ? collect([])
        : width
          ? new Tuple(Array.from({ length: width }, () => NA))
          : NA;
    if (sameSymbol && sameFrame) {
      const value = this.evaluate(valueNode, frame);
      if (this.security) {
        const records = this.security.records.get(path) ?? [];
        records[this.rt.bar] = value;
        this.security.records.set(path, records);
      }

      return lower ? collect([value]) : value;
    }
    if (this.security) {
      // Nested requests to yet another context are not evaluated.
      return empty();
    }
    const frameInfo = timeframe ?? {
      label: timeframePeriod(meta.tfSeconds),
      sec: meta.tfSeconds,
      kind: 'sec' as const,
      n: 1,
    };
    const key = `${ticker}@${frameInfo.label}`;
    const run = this.securityRun(
      { key, symbol, modifier, timeframe: frameInfo },
      splitTicker(current).symbol === symbol && sameFrame,
      splitTicker(current).symbol === symbol,
    );
    const values = run?.records.get(path);
    if (!run || !values) {
      return empty();
    }
    const alignKey = `${path}|${gaps}|${lookahead}`;
    let alignment = run.alignments.get(alignKey);
    if (!alignment) {
      alignment = alignBars(this.rt.bars, meta.tfSeconds, run.bars, frameInfo.sec, {
        gaps,
        lookahead,
      });
      run.alignments.set(alignKey, alignment);
    }
    if (lower) {
      const [start, end] = alignment.ranges?.[this.rt.bar] ?? [0, 0];

      return collect(values.slice(start, end));
    }
    const index = alignment.single[this.rt.bar]!;

    return index >= 0 && values[index] !== undefined ? values[index]! : empty();
  }

  /** Another symbol's bars at the chart timeframe (request.currency_rate). */
  private chartFrameDataset(symbol: string): Bars | null | undefined {
    if (this.security) {
      return null;
    }
    const seconds = this.rt.meta.tfSeconds;
    const timeframe = {
      label: timeframePeriod(seconds),
      sec: seconds,
      kind: 'sec' as const,
      n: 1,
    };
    const key = `${symbol}@${timeframe.label}`;
    const bars = this.options.datasets?.[key];
    if (bars === undefined) {
      this.needs.set(key, securityNeed({ key, symbol, modifier: '', timeframe }));
    }

    return bars;
  }

  /** Runs the whole script on the requested symbol/timeframe once, when its data exists. */
  private securityRun(
    target: SecurityTarget,
    chartData: boolean,
    sameSymbol = false,
  ): SecurityRun | null {
    if (this.securityRuns.has(target.key)) {
      return this.securityRuns.get(target.key)!;
    }
    let bars: Bars | null | undefined = chartData
      ? this.options.bars
      : this.options.datasets?.[target.key];
    if (bars === undefined) {
      this.needs.set(target.key, securityNeed(target));
    }
    if (!bars && sameSymbol && target.timeframe.sec > this.rt.meta.tfSeconds) {
      // Until the host supplies the requested dataset (or when it cannot), a higher
      // timeframe of the chart's own symbol is built from the chart bars.
      bars = aggregateBars(
        this.options.bars,
        target.timeframe.sec,
        this.rt.meta.timezone ?? 'UTC',
      );
    } else if (bars === undefined) {
      return null;
    }
    const sourceSeconds = (bars as { srcSec?: number } | null | undefined)?.srcSec;
    if (
      bars &&
      !chartData &&
      sourceSeconds &&
      (sourceSeconds < target.timeframe.sec || target.timeframe.kind === 'month')
    ) {
      bars = aggregateBars(bars, target.timeframe.sec, this.rt.meta.timezone ?? 'UTC');
    }
    if (bars && target.modifier === 'ha') {
      bars = heikinAshi(bars);
    }
    if (!bars) {
      this.securityRuns.set(target.key, null);

      return null;
    }
    const run: SecurityRun = { target, bars, records: new Map(), alignments: new Map() };
    this.securityRuns.set(target.key, run);
    const { meta } = this.rt;
    const symbolName = target.symbol.split(':').pop() ?? target.symbol;
    const child = new Interpreter(
      this.analysis,
      this.options,
      bars,
      {
        ...meta,
        ticker: symbolName,
        tickerid: target.modifier ? `${target.symbol}#${target.modifier}` : target.symbol,
        tfSeconds: target.timeframe.sec,
        mainTfSeconds: meta.mainTfSeconds ?? meta.tfSeconds,
        lastBarRealtime: false,
      },
      run,
    );
    // A failing requested context leaves its later values na, as on TradingView.
    child.runAll(performance.now() + (this.options.timeoutMs ?? 30_000));

    return run;
  }

  // ---------- statements ----------

  private block(block: Block, frame: Frame, scope = new Scope(frame.scope)): PineValue {
    const inner: Frame = { instance: frame.instance, scope };
    let last: PineValue = NA;
    for (const statement of block.body) {
      last = this.statement(statement, inner);
    }

    return last;
  }

  private statement(statement: Statement, frame: Frame): PineValue {
    this.rt.span = statement.span;
    switch (statement.kind) {
      case 'declaration': {
        const record = slot(frame.instance, statement, () => ({
          series: new Series(),
          started: false,
        }));
        if (statement.mode && record.started) {
          record.series.push(record.series.get(0));
        } else {
          record.series.push(
            this.coerce(this.evaluate(statement.value, frame), statement.type),
          );
          record.started = true;
        }
        frame.scope.set(statement.name, record.series);

        return record.series.get(0);
      }
      case 'tuple-declaration': {
        const value = this.evaluate(statement.value, frame);
        const items = value instanceof Tuple ? value.items : [];
        statement.names.forEach((name, index) => {
          const series = slot(frame.instance, name, () => new Series());
          series.push(items[index] ?? NA);
          frame.scope.set(name.name, series);
        });

        return value;
      }
      case 'assignment':
        return this.assign(statement, frame);
      case 'expression':
        return this.evaluate(statement.expression, frame);
      case 'break':
        throw BREAK;
      case 'continue':
        throw CONTINUE;
      default:
        return NA;
    }
  }

  private assign(statement: Extract<Statement, { kind: 'assignment' }>, frame: Frame) {
    const { target, operator } = statement;
    const value = this.evaluate(statement.value, frame);
    const combine = (current: PineValue) =>
      operator === ':=' ? value : this.binaryValue(operator[0]!, current, value, false);
    if (target.kind === 'identifier') {
      const series = frame.scope.lookup(target.name);
      if (!series) {
        return this.rt.error(`Undeclared identifier '${target.name}'`, target.span);
      }
      const next = combine(series.get(0));
      series.set(next);

      return next;
    }
    if (target.kind === 'member') {
      const object = this.evaluate(target.object, frame);
      if (!(object instanceof PineObject)) {
        return this.rt.error(
          `Cannot assign field '${target.property}' of an na object`,
          target.span,
        );
      }
      const next = combine(object.fields.get(target.property) ?? NA);
      object.fields.set(target.property, next);

      return next;
    }

    return this.rt.error('Invalid assignment target', target.span);
  }

  private coerce(value: PineValue, type?: TypeRef): PineValue {
    if (
      type &&
      !type.arraySuffix &&
      !NUMERIC_TYPES.has(type.name) &&
      typeof value === 'number' &&
      Number.isNaN(value)
    ) {
      return null;
    }

    return value;
  }

  // ---------- expressions ----------

  evaluate(expression: Expression, frame: Frame): PineValue {
    switch (expression.kind) {
      case 'number':
      case 'string':
      case 'bool':
        return expression.value;
      case 'color': {
        const parsed = parseColor(expression.value);

        return parsed ? formatColor(parsed) : expression.value;
      }
      case 'identifier':
        return this.identifier(expression.name, expression, frame);
      case 'member':
        return this.member(expression, frame);
      case 'call':
        return this.call(expression, frame);
      case 'history':
        return this.history(expression, frame);
      case 'unary': {
        const operand = this.evaluate(expression.operand, frame);
        if (expression.operator === 'not') {
          return isNa(operand) ? this.rt.version >= 6 : !truthy(operand);
        }

        return expression.operator === '-' ? -num(operand) : num(operand);
      }
      case 'binary':
        return this.binary(expression, frame);
      case 'ternary':
        return truthy(this.evaluate(expression.condition, frame))
          ? this.evaluate(expression.whenTrue, frame)
          : this.evaluate(expression.whenFalse, frame);
      case 'tuple':
        return new Tuple(expression.items.map((item) => this.evaluate(item, frame)));
      case 'if':
        return this.ifExpression(expression, frame);
      case 'switch':
        return this.switchExpression(expression, frame);
      case 'for':
        return this.forLoop(expression, frame);
      case 'for-in':
        return this.forIn(expression, frame);
      case 'while':
        return this.whileLoop(expression, frame);
    }
  }

  private identifier(name: string, node: object, frame: Frame): PineValue {
    const series = frame.scope.lookup(name);
    if (series) {
      return series.get(0);
    }
    const value = this.named(name, node, frame);
    if (value === undefined) {
      return this.rt.error(`Undeclared identifier '${name}'`);
    }

    return value;
  }

  /** `a.b.c` as a dotted name when its root is not a variable in scope. */
  private qualified(expression: Expression, frame: Frame): string | null {
    const dotted = this.dottedName(expression);

    return dotted && !frame.scope.lookup(dotted.root) ? dotted.name : null;
  }

  /** `a.b.c` as one cached string (the same string object on every evaluation). */
  private dottedName(expression: Expression): { root: string; name: string } | null {
    let dotted = this.dotted.get(expression);
    if (dotted === undefined) {
      if (expression.kind === 'identifier') {
        dotted = { root: expression.name, name: expression.name };
      } else if (expression.kind === 'member') {
        const object = this.dottedName(expression.object);
        dotted = object && {
          root: object.root,
          name: `${object.name}.${expression.property}`,
        };
      } else {
        dotted = null;
      }
      this.dotted.set(expression, dotted);
    }

    return dotted;
  }

  private member(
    expression: Extract<Expression, { kind: 'member' }>,
    frame: Frame,
  ): PineValue {
    const name = this.qualified(expression, frame);
    if (name !== null) {
      const value = this.named(name, expression, frame);
      if (value !== undefined) {
        return value;
      }
      if (!this.isValueName(expression.object, frame)) {
        return this.rt.error(`Undeclared identifier '${name}'`, expression.span);
      }
    }
    const object = this.evaluate(expression.object, frame);
    if (object instanceof PineObject) {
      if (!object.fields.has(expression.property) && !this.udtNames.has(object)) {
        return this.rt.error(
          `Unknown field '${expression.property}'`,
          expression.propertySpan,
        );
      }

      return object.fields.get(expression.property) ?? NA;
    }
    // A variable named like a namespace (an input called `position`) does not hide
    // that namespace's constants (`position.top_left`).
    const dotted = this.dottedName(expression);
    if (dotted && !(object instanceof PineObject)) {
      const constant = this.named(dotted.name, expression, frame);
      if (constant !== undefined) {
        return constant;
      }
    }
    if (isNa(object)) {
      return this.rt.error(
        `Cannot access field '${expression.property}' of an na object`,
        expression.span,
      );
    }

    return this.rt.error(
      `Unknown field '${expression.property}'`,
      expression.propertySpan,
    );
  }

  /** True when the member's object evaluates to a value (not a bare namespace). */
  private isValueName(expression: Expression, frame: Frame): boolean {
    const name = this.qualified(expression, frame);

    return name === null || this.named(name, expression, frame) !== undefined;
  }

  /** Built-in variable, constant, enum member or namespace constant; undefined when unknown. */
  private named(name: string, node: object, frame: Frame): PineValue | undefined {
    if (this.rt.version === 4 && V4_VARIABLES[name]) {
      return this.named(V4_VARIABLES[name]!, node, frame);
    }
    const { bars, bar, meta } = this.rt;
    const last = bars.t.length - 1;
    const tf = meta.tfSeconds;
    const price = this.priceAt(name, bar);
    if (price !== undefined) {
      return price;
    }
    switch (name) {
      case 'na':
        return NA;
      case 'last_bar_index':
        if (bar < this.checkpointLimit) {
          this.tailDependentBeforeCheckpoint = true;
        }

        return last;
      case 'last_bar_time':
        if (bar < this.checkpointLimit) {
          this.tailDependentBeforeCheckpoint = true;
        }

        return bars.t[last] ?? NA;
      case 'timenow':
        if (bar < this.checkpointLimit) {
          this.tailDependentBeforeCheckpoint = true;
        }

        return meta.replay ? (bars.t[last] ?? NA) : (meta.now ?? bars.t[last] ?? NA);
      case 'year':
      case 'month':
      case 'dayofmonth':
      case 'dayofweek':
      case 'hour':
      case 'minute':
      case 'second':
      case 'weekofyear':
        return this.library[name]!.call(this.context(node, frame), []);
      case 'barstate.isfirst':
        return bar === 0;
      case 'barstate.islast':
        return bar === last;
      case 'barstate.ishistory':
        return !(meta.lastBarRealtime && bar === last);
      case 'barstate.isrealtime':
        return Boolean(meta.lastBarRealtime && bar === last);
      case 'barstate.isnew':
        return true;
      case 'barstate.isconfirmed':
        return !(meta.lastBarRealtime && bar === last);
      case 'barstate.islastconfirmedhistory':
        if (bar < this.checkpointLimit && meta.lastBarRealtime && bar === last - 1) {
          this.tailDependentBeforeCheckpoint = true;
        }

        return bar === (meta.lastBarRealtime ? last - 1 : last);
      case 'syminfo.ticker':
      case 'syminfo.root':
      case 'syminfo.description':
        return meta.ticker;
      case 'syminfo.tickerid':
        return meta.tickerid ?? meta.ticker;
      case 'syminfo.prefix':
        return (meta.tickerid ?? '').split(':')[0] ?? '';
      case 'syminfo.mintick':
        return meta.mintick ?? 0.01;
      case 'syminfo.pointvalue':
        return 1;
      case 'syminfo.timezone':
        return meta.timezone ?? 'UTC';
      case 'syminfo.currency':
        return meta.currency ?? 'USD';
      case 'syminfo.basecurrency':
        return meta.basecurrency ?? '';
      case 'syminfo.type':
        return 'cfd';
      case 'syminfo.session':
        return 'regular';
      case 'syminfo.volumetype':
        return 'base';
      case 'timeframe.period':
        return timeframePeriod(tf);
      case 'timeframe.main_period':
        return timeframePeriod(meta.mainTfSeconds ?? tf);
      case 'chart.bg_color':
        return meta.chartBg ?? '#ffffffff';
      case 'chart.fg_color':
        return meta.chartFg ?? '#000000ff';
      case 'chart.left_visible_bar_time':
        return meta.visibleLeft ?? bars.t[0] ?? NA;
      case 'chart.right_visible_bar_time':
        if (bar < this.checkpointLimit && meta.visibleRight === undefined) {
          this.tailDependentBeforeCheckpoint = true;
        }

        return meta.visibleRight ?? bars.t[last] ?? NA;
      case 'chart.is_standard':
        return true;
      case 'chart.is_heikinashi':
      case 'chart.is_renko':
      case 'chart.is_linebreak':
      case 'chart.is_kagi':
      case 'chart.is_pnf':
      case 'chart.is_range':
        return false;
      case 'timeframe.multiplier': {
        const period = timeframePeriod(tf);

        return Number.parseInt(period, 10) || 1;
      }
      case 'timeframe.isintraday':
        return tf < 86_400;
      case 'timeframe.isseconds':
        return tf < 60;
      case 'timeframe.isminutes':
        return tf >= 60 && tf < 86_400;
      case 'timeframe.isdaily':
        return tf >= 86_400 && tf < 604_800;
      case 'timeframe.isweekly':
        return tf >= 604_800 && tf < 2_592_000;
      case 'timeframe.ismonthly':
        return tf >= 2_592_000;
      case 'timeframe.isdwm':
        return tf >= 86_400;
      case 'timeframe.isticks':
        return false;
      case 'dayofweek.sunday':
        return 1;
      case 'dayofweek.monday':
        return 2;
      case 'dayofweek.tuesday':
        return 3;
      case 'dayofweek.wednesday':
        return 4;
      case 'dayofweek.thursday':
        return 5;
      case 'dayofweek.friday':
        return 6;
      case 'dayofweek.saturday':
        return 7;
      default:
        break;
    }
    if (name in colorConstants) {
      return colorConstants[name]!;
    }
    if (name in mathConstants) {
      return mathConstants[name]!;
    }
    if (STRATEGY_VARIABLES.has(name)) {
      return strategyVariable(this.rt.strategy, name) ?? NA;
    }
    const taVariable = this.taVars[name];
    if (taVariable) {
      return taVariable(this.context(node, frame));
    }
    if (/^(label|line|box|table|polyline|linefill)\.all$/.test(name)) {
      return this.library[name]!.call(this.context(node, frame), []);
    }
    const dot = name.lastIndexOf('.');
    if (dot > 0) {
      const members = this.enums.get(name.slice(0, dot));
      const member = members?.get(name.slice(dot + 1));
      if (member) {
        return member;
      }
      const constant = members ? undefined : constantValue(name);
      if (constant !== undefined) {
        return constant;
      }
    }

    return undefined;
  }

  /** OHLCV-derived built-ins at an absolute bar; undefined for other names. */
  private priceAt(name: string, at: number): PineValue | undefined {
    const { bars } = this.rt;
    const valid = at >= 0 && at < bars.t.length;
    const read = (key: 'o' | 'h' | 'l' | 'c' | 'v') => (valid ? bars[key][at]! : NA);
    if (name in PRICE_KEYS) {
      return read(PRICE_KEYS[name as keyof typeof PRICE_KEYS]);
    }
    switch (name) {
      case 'hl2':
        return (read('h') + read('l')) / 2;
      case 'hlc3':
        return (read('h') + read('l') + read('c')) / 3;
      case 'ohlc4':
        return (read('o') + read('h') + read('l') + read('c')) / 4;
      case 'hlcc4':
        return (read('h') + read('l') + 2 * read('c')) / 4;
      case 'time':
        return valid ? bars.t[at]! : NA;
      case 'time_close':
        return valid ? bars.t[at]! + this.rt.meta.tfSeconds * 1000 : NA;
      case 'bar_index':
        return valid ? at : NA;
      default:
        return undefined;
    }
  }

  private history(expression: HistoryExpression, frame: Frame): PineValue {
    const offset = Math.trunc(num(this.evaluate(expression.offset, frame)));
    if (Number.isNaN(offset)) {
      return NA;
    }
    if (offset < 0) {
      return this.rt.error(
        `Invalid history reference offset ${offset}`,
        expression.offset.span,
      );
    }
    const { target } = expression;
    if (target.kind === 'identifier') {
      const series = frame.scope.lookup(target.name);
      if (series) {
        return series.get(offset);
      }
      const name =
        this.rt.version === 4 && V4_VARIABLES[target.name]
          ? V4_VARIABLES[target.name]!
          : target.name;
      const direct = this.priceAt(name, this.rt.bar - offset);
      if (direct !== undefined) {
        return direct;
      }
    }
    // Any other expression: evaluate it every time it is reached and keep its history.
    const value = this.evaluate(target, frame);
    const series = slot(frame.instance, expression, () => new Series());
    series.push(value);

    return series.get(offset);
  }

  private binary(
    expression: Extract<Expression, { kind: 'binary' }>,
    frame: Frame,
  ): PineValue {
    const { operator } = expression;
    if (operator === 'and' || operator === 'or') {
      const left = truthy(this.evaluate(expression.left, frame));
      // v6 short-circuits; earlier versions always evaluate both operands.
      if (this.rt.version >= 6 && (operator === 'and' ? !left : left)) {
        return left;
      }
      const right = truthy(this.evaluate(expression.right, frame));

      return operator === 'and' ? left && right : left || right;
    }
    const left = this.evaluate(expression.left, frame);
    const right = this.evaluate(expression.right, frame);

    return this.binaryValue(operator, left, right, this.integerDivision.has(expression));
  }

  private binaryValue(
    operator: string,
    left: PineValue,
    right: PineValue,
    truncate: boolean,
  ): PineValue {
    if (operator === '+' && (typeof left === 'string' || typeof right === 'string')) {
      return left === null || right === null ? null : `${str(left)}${str(right)}`;
    }
    if (operator === '==' || operator === '!=') {
      const numeric = typeof left === 'number' || typeof right === 'number';
      if (numeric && (isNa(left) || isNa(right))) {
        return false;
      }
      const equal = numeric ? num(left) === num(right) : left === right;

      return operator === '==' ? equal : !equal;
    }
    const a = num(left);
    const b = num(right);
    switch (operator) {
      case '+':
        return a + b;
      case '-':
        return a - b;
      case '*':
        return a * b;
      case '/':
        if (b === 0) {
          return NA;
        }

        return truncate ? Math.trunc(a / b) : a / b;
      case '%':
        return b === 0 ? NA : a % b;
      default:
        break;
    }
    if (typeof left === 'string' && typeof right === 'string') {
      return compare(operator, left, right);
    }
    if (Number.isNaN(a) || Number.isNaN(b)) {
      return false;
    }

    return compare(operator, a, b);
  }

  private ifExpression(
    expression: Extract<Expression, { kind: 'if' }>,
    frame: Frame,
  ): PineValue {
    if (truthy(this.evaluate(expression.condition, frame))) {
      return this.block(expression.then, frame);
    }
    const otherwise = expression.otherwise;
    if (!otherwise) {
      return NA;
    }

    return otherwise.kind === 'if'
      ? this.ifExpression(otherwise, frame)
      : this.block(otherwise, frame);
  }

  private switchExpression(
    expression: Extract<Expression, { kind: 'switch' }>,
    frame: Frame,
  ) {
    const subject = expression.subject
      ? this.evaluate(expression.subject, frame)
      : undefined;
    let fallback: Block | undefined;
    for (const item of expression.cases) {
      if (!item.match) {
        fallback = item.body;
        continue;
      }
      const match = this.evaluate(item.match, frame);
      const hit =
        subject === undefined
          ? truthy(match)
          : this.binaryValue('==', subject, match, false) === true;
      if (hit) {
        return this.block(item.body, frame);
      }
    }

    return fallback ? this.block(fallback, frame) : NA;
  }

  private tick() {
    this.iterations += 1;
    if (this.iterations > this.maxIterations) {
      this.rt.error(
        `Loop takes too long to execute (more than ${this.maxIterations} iterations on one bar)`,
      );
    }
  }

  /** Runs one loop body; returns false on `break`. */
  private loopBody(
    body: Block,
    frame: Frame,
    scope: Scope,
    result: { last: PineValue },
  ): boolean {
    try {
      result.last = this.block(body, frame, new Scope(scope));
    } catch (signal) {
      if (signal === BREAK) {
        return false;
      }
      if (signal !== CONTINUE) {
        throw signal;
      }
    }

    return true;
  }

  private forLoop(
    expression: Extract<Expression, { kind: 'for' }>,
    frame: Frame,
  ): PineValue {
    const start = num(this.evaluate(expression.from, frame));
    let end = num(this.evaluate(expression.to, frame));
    const step = expression.step
      ? Math.abs(num(this.evaluate(expression.step, frame)))
      : 1;
    const result = { last: NA as PineValue };
    if ([start, end, step].some(Number.isNaN) || step === 0) {
      return NA;
    }
    const scope = new Scope(frame.scope);
    const counter = slot(frame.instance, expression, () => new Series());
    scope.set(expression.counter, counter);
    const direction = end >= start ? 1 : -1;
    for (
      let value = start;
      direction > 0 ? value <= end : value >= end;
      value += direction * step
    ) {
      this.tick();
      counter.push(value);
      if (!this.loopBody(expression.body, frame, scope, result)) {
        break;
      }
      if (this.rt.version >= 6) {
        // v6 re-evaluates the end boundary on every iteration.
        end = num(this.evaluate(expression.to, { instance: frame.instance, scope }));
      }
    }

    return result.last;
  }

  private forIn(
    expression: Extract<Expression, { kind: 'for-in' }>,
    frame: Frame,
  ): PineValue {
    const collection = this.evaluate(expression.collection, frame);
    const result = { last: NA as PineValue };
    const scope = new Scope(frame.scope);
    const bindings = slot(frame.instance, expression, () =>
      expression.names.map(() => new Series()),
    );
    expression.names.forEach((name, index) => scope.set(name, bindings[index]!));
    const run = (key: PineValue, value: PineValue) => {
      this.tick();
      if (bindings.length > 1) {
        bindings[0]!.push(key);
        bindings[1]!.push(value);
      } else {
        bindings[0]!.push(value);
      }

      return this.loopBody(expression.body, frame, scope, result);
    };
    if (collection instanceof PineArray) {
      for (let index = 0; index < collection.items.length; index++) {
        if (!run(index, collection.items[index]!)) {
          break;
        }
      }
    } else if (collection instanceof PineMap) {
      for (const [key, value] of [...collection.entries]) {
        if (!run(key, value)) {
          break;
        }
      }
    } else if (collection instanceof PineMatrix) {
      for (let index = 0; index < collection.rowCount; index++) {
        if (
          !run(index, new PineArray([...collection.rows[index]!], collection.elementType))
        ) {
          break;
        }
      }
    } else if (!isNa(collection)) {
      return this.rt.error(
        'for...in requires an array, map or matrix',
        expression.collection.span,
      );
    }

    return result.last;
  }

  private whileLoop(
    expression: Extract<Expression, { kind: 'while' }>,
    frame: Frame,
  ): PineValue {
    const result = { last: NA as PineValue };
    while (truthy(this.evaluate(expression.condition, frame))) {
      this.tick();
      if (!this.loopBody(expression.body, frame, frame.scope, result)) {
        break;
      }
    }

    return result.last;
  }

  // ---------- calls ----------

  private call(expression: CallExpression, frame: Frame): PineValue {
    const { callee } = expression;
    if (callee.kind === 'identifier') {
      return this.callNamed(callee.name, expression, frame);
    }
    if (callee.kind === 'member') {
      const name = this.qualified(callee, frame);
      if (name !== null && this.isCallable(name)) {
        return this.callNamed(name, expression, frame);
      }
      const dotted = name === null ? null : this.dottedName(callee);
      if (dotted && this.taAliases.has(dotted.root)) {
        // `import TradingView/ta/7 as ta7`: ta7.fn() is the built-in ta.fn().
        return this.callNamed(`ta.${callee.property}`, expression, frame);
      }
      if (name !== null && this.imports.has(name.split('.')[0]!)) {
        return this.rt.error(
          `Library '${name.split('.')[0]}' is not available`,
          callee.span,
        );
      }
      const target = this.evaluate(callee.object, frame);

      return this.callMethod(target, callee.property, expression, frame);
    }

    return this.rt.error('Expression is not callable', callee.span);
  }

  private resolveBuiltin(name: string): Builtin | null {
    let builtin = this.resolved.get(name);
    if (builtin === undefined) {
      const alias = this.rt.version === 4 ? V4_FUNCTIONS[name] : undefined;
      builtin =
        this.library[alias ?? name] ??
        drawingAccessor(alias ?? name) ??
        this.native(name);
      this.resolved.set(name, builtin);
    }

    return builtin;
  }

  /** A trusted application function (compiler/native.ts) as a built-in. */
  private native(name: string): Builtin | null {
    const native = nativeFunction(name);
    if (!native) {
      return null;
    }

    return {
      params: native.params,
      call: (ctx, args) => {
        if (ctx.rt.bar < this.checkpointLimit) {
          this.usedNativeBeforeCheckpoint = true;
        }
        const { bars, bar, meta } = ctx.rt;
        const data = native.call(args, {
          bars,
          bar,
          meta,
          confirmed: !(meta.lastBarRealtime && bar === bars.t.length - 1),
          site: ctx.site,
        });

        return toPineValue(data, name);
      },
    };
  }

  private isCallable(name: string): boolean {
    let callable = this.callable.get(name);
    if (callable === undefined) {
      callable = this.computeCallable(name);
      this.callable.set(name, callable);
    }

    return callable;
  }

  private computeCallable(name: string): boolean {
    if (
      this.functions.has(name) ||
      this.methods.has(name) ||
      name === 'request.security' ||
      name === 'request.security_lower_tf'
    ) {
      return true;
    }
    const dot = name.lastIndexOf('.');
    if (dot > 0 && this.types.has(name.slice(0, dot))) {
      return true;
    }

    return this.resolveBuiltin(name) !== null;
  }

  private callNamed(name: string, expression: CallExpression, frame: Frame): PineValue {
    let target = this.dispatch.get(name);
    if (!target) {
      target = this.resolveCall(name);
      this.dispatch.set(name, target);
    }
    switch (target.kind) {
      case 'security':
        return this.requestSecurity(expression, frame, target.lower);
      case 'user':
        return this.callUser(target.declarations, expression, frame, []);
      case 'type':
        return this.typeCall(target.type, target.member, expression, frame);
      case 'builtin': {
        if (!this.constantCall(name, expression)) {
          return this.callBuiltin(name, target.builtin, expression, frame, []);
        }
        // Pure built-ins of constant arguments (inputs, colors, math on literals) give
        // the same value on every bar of a run.
        const cached = this.constants.get(expression);
        if (cached !== undefined) {
          return cached.value;
        }
        const value = this.callBuiltin(name, target.builtin, expression, frame, []);
        this.constants.set(expression, { value });

        return value;
      }
      default:
        return this.rt.error(
          `Could not find function or function reference '${name}'`,
          expression.callee.span,
        );
    }
  }

  /** A pure built-in whose arguments are all literals or built-in constants. */
  private constantCall(name: string, expression: CallExpression): boolean {
    let constant = this.constantCalls.get(expression);
    if (constant === undefined) {
      // Inputs are constant whatever their arguments (Pine requires const ones).
      constant =
        (name.startsWith('input.') && name !== 'input.source') ||
        (isPureBuiltin(name) &&
          expression.typeArgs.length === 0 &&
          expression.args.every((argument) => this.isConstantExpression(argument.value)));
      this.constantCalls.set(expression, constant);
    }

    return constant;
  }

  /**
   * Global variables declared once (nowhere else in the script), never reassigned and
   * initialised with a constant expression.
   */
  private constantNames(): Set<string> {
    if (this.constantNameSet) {
      return this.constantNameSet;
    }
    const names = new Set<string>();
    this.constantNameSet = names;
    const { declarationCounts, assigned } = this.analysis;
    let changed = true;
    while (changed) {
      changed = false;
      for (const statement of this.script.body) {
        if (
          statement.kind === 'declaration' &&
          !statement.mode &&
          !names.has(statement.name) &&
          declarationCounts.get(statement.name) === 1 &&
          !assigned.has(statement.name) &&
          this.isConstantExpression(statement.value)
        ) {
          names.add(statement.name);
          changed = true;
        }
      }
    }

    return names;
  }

  private isConstantExpression(expression: Expression): boolean {
    switch (expression.kind) {
      case 'number':
      case 'string':
      case 'bool':
      case 'color':
        return true;
      case 'unary':
        return this.isConstantExpression(expression.operand);
      case 'identifier':
        return this.constantNames().has(expression.name);
      case 'binary':
        return (
          this.isConstantExpression(expression.left) &&
          this.isConstantExpression(expression.right)
        );
      case 'ternary':
        return (
          this.isConstantExpression(expression.condition) &&
          this.isConstantExpression(expression.whenTrue) &&
          this.isConstantExpression(expression.whenFalse)
        );
      case 'member': {
        const dotted = this.dottedName(expression);

        return (
          dotted !== null &&
          !this.analysis.declared.has(dotted.root) &&
          CONSTANT_NAMESPACES.has(dotted.root) &&
          !dotted.name.endsWith('.all')
        );
      }
      case 'call': {
        const callee = this.dottedName(expression.callee);

        return (
          callee !== null &&
          !this.analysis.declared.has(callee.root) &&
          !this.functions.has(callee.name) &&
          this.constantCall(callee.name, expression)
        );
      }
      default:
        return false;
    }
  }

  /** What a function name refers to; user declarations and types are static. */
  private resolveCall(name: string): CallTarget {
    const resolved = this.rt.version === 4 ? (V4_FUNCTIONS[name] ?? name) : name;
    if (resolved === 'request.security' || resolved === 'request.security_lower_tf') {
      return { kind: 'security', lower: resolved === 'request.security_lower_tf' };
    }
    const declarations = this.functions.get(name) ?? this.methods.get(name);
    if (declarations) {
      return { kind: 'user', declarations };
    }
    const dot = name.lastIndexOf('.');
    const type = dot > 0 ? this.types.get(name.slice(0, dot)) : undefined;
    if (type) {
      return { kind: 'type', type, member: name.slice(dot + 1) };
    }
    const builtin = this.resolveBuiltin(name);

    return builtin ? { kind: 'builtin', builtin } : { kind: 'missing' };
  }

  private callMethod(
    target: PineValue,
    method: string,
    expression: CallExpression,
    frame: Frame,
  ) {
    const user = this.methods.get(method);
    if (user) {
      const matches = user.filter((declaration) =>
        this.typeMatches(target, declaration.params[0]?.type),
      );
      if (matches.length) {
        return this.callUser(matches, expression, frame, [target]);
      }
    }
    if (target instanceof PineObject && this.udtNames.has(target)) {
      if (method === 'copy') {
        return this.copyObject(target);
      }
      if (method === 'delete') {
        target.deleted = true;

        return null;
      }
    }
    const namespace = methodNamespace(target);
    const builtin = namespace ? this.resolveBuiltin(`${namespace}.${method}`) : null;
    if (!builtin) {
      if (isNa(target) && method === 'delete') {
        // Deleting an na drawing or object does nothing, as on TradingView.
        return null;
      }
      if (isNa(target)) {
        return this.rt.error(
          `Cannot call method '${method}' on an na value`,
          expression.callee.span,
        );
      }

      return this.rt.error(`Could not find method '${method}'`, expression.callee.span);
    }

    return this.callBuiltin(`${namespace}.${method}`, builtin, expression, frame, [
      target,
    ]);
  }

  /** Evaluates arguments in source order and places them by parameter name. */
  private bindArguments(
    params: string[],
    expression: CallExpression,
    frame: Frame,
    prefix: PineValue[],
  ): { values: PineValue[]; named: Record<string, PineValue>; sources: Expression[] } {
    const values: PineValue[] = prefix.length ? [...prefix] : [];
    let named: Record<string, PineValue> = NO_NAMED;
    let position = prefix.length;
    for (const argument of expression.args) {
      const value = this.evaluate(argument.value, frame);
      if (argument.name) {
        if (named === NO_NAMED) {
          named = {};
        }
        named[argument.name] = value;
        const at = params.indexOf(argument.name);
        if (at >= 0) {
          values[at] = value;
        }
      } else {
        values[position] = value;
        position += 1;
      }
    }

    return {
      values,
      named,
      sources: this.layout(params, expression, prefix.length).sources,
    };
  }

  /** Static argument placement of a call: source expressions by parameter slot. */
  private layout(
    params: string[],
    expression: CallExpression,
    prefix: number,
  ): { sources: Expression[]; positional: number } {
    let layout = this.layouts.get(expression);
    if (!layout) {
      const sources: Expression[] = [];
      let position = prefix;
      for (const argument of expression.args) {
        if (argument.name) {
          const at = params.indexOf(argument.name);
          if (at >= 0) {
            sources[at] = argument.value;
          }
        } else {
          sources[position] = argument.value;
          position += 1;
        }
      }
      layout = { sources, positional: position };
      this.layouts.set(expression, layout);
    }

    return layout;
  }

  /** History of an argument that is a variable or an OHLCV/time built-in. */
  private sourceHistory(expression: Expression | undefined, frame: Frame) {
    if (expression?.kind !== 'identifier') {
      return null;
    }
    const series = frame.scope.lookup(expression.name);
    if (series) {
      return { size: series.length, get: (offset: number) => num(series.get(offset)) };
    }
    const name =
      this.rt.version === 4 && V4_VARIABLES[expression.name]
        ? V4_VARIABLES[expression.name]!
        : expression.name;
    const bar = this.rt.bar;
    if (this.priceAt(name, bar) === undefined) {
      return null;
    }

    return {
      size: bar + 1,
      get: (offset: number) => num(this.priceAt(name, bar - offset)),
    };
  }

  private context(
    node: object,
    frame: Frame,
    span = this.rt.span,
    sources: Expression[] = NO_SOURCES,
    named: Record<string, PineValue> = NO_NAMED,
    positional = 0,
  ): CallContext {
    let record = frame.instance.slots.get(node) as BuiltinSlot | undefined;
    if (record === undefined) {
      record = {
        site: frame.instance === this.root ? node : {},
        state: undefined,
        order: this.analysis.orders.get(node) ?? 0,
      };
      frame.instance.slots.set(node, record);
    }

    return new BuiltinContext(
      this,
      record,
      node,
      frame,
      span ?? DEFAULT_SPAN,
      sources,
      named,
      positional,
    );
  }

  /** History of a call argument, for BuiltinContext. */
  argumentHistory(source: Expression | undefined, frame: Frame) {
    return this.sourceHistory(source, frame);
  }

  private callBuiltin(
    name: string,
    builtin: Builtin,
    expression: CallExpression,
    frame: Frame,
    prefix: PineValue[],
  ): PineValue {
    if (name === 'math.random' && this.rt.bar < this.checkpointLimit) {
      this.tailDependentBeforeCheckpoint = true;
    }
    const { values, named, sources } = this.bindArguments(
      builtin.params,
      expression,
      frame,
      prefix,
    );
    if (DECLARATIONS.has(name) && !this.declaration) {
      this.registerDeclaration(name, builtin.params, values, named);
    }
    const generic = this.genericCall(name, expression.typeArgs, values);
    if (generic !== undefined) {
      return generic;
    }
    const previousSpan = this.rt.span;
    this.rt.span = expression.span;
    const result = builtin.call(
      this.context(
        expression,
        frame,
        expression.span,
        sources,
        named,
        this.layout(builtin.params, expression, prefix.length).positional,
      ),
      values,
    );
    this.rt.span = previousSpan;

    return result === undefined ? NA : result;
  }

  private registerDeclaration(
    kind: string,
    params: string[],
    values: PineValue[],
    named: Record<string, PineValue>,
  ) {
    const options: Record<string, PineValue> = { ...named };
    params.forEach((param, index) => {
      if (values[index] !== undefined && options[param] === undefined) {
        options[param] = values[index]!;
      }
    });
    this.declaration = { kind: kind === 'study' ? 'indicator' : kind, options };
    if (kind === 'strategy' && !this.security) {
      this.rt.strategy = this.createBroker(options);
    }
    for (const [option, type] of Object.entries(DRAWING_LIMITS)) {
      const limit = num(options[option]);
      if (!Number.isNaN(limit)) {
        this.rt.out.limits[type] = limit;
      }
    }
  }

  /** The broker emulator configured by strategy()'s arguments (Pine defaults otherwise). */
  private createBroker(options: Record<string, PineValue>): Broker {
    const number = (name: string, fallback: number) => {
      const value = num(options[name]);

      return Number.isNaN(value) ? fallback : value;
    };
    const text = (name: string, fallback: string) =>
      typeof options[name] === 'string' ? (options[name] as string) : fallback;

    return new Broker(this.rt.bars, {
      initialCapital: number('initial_capital', 1_000_000),
      qtyType: text('default_qty_type', 'fixed'),
      qtyValue: number('default_qty_value', 1),
      pyramiding: number('pyramiding', 0),
      commissionType: text('commission_type', 'percent'),
      commissionValue: number('commission_value', 0),
      slippage: number('slippage', 0),
      processOnClose: options.process_orders_on_close === true,
      closeEntriesRule: text('close_entries_rule', 'FIFO').toUpperCase(),
      mintick: this.rt.meta.mintick ?? 0.01,
      pointValue: 1,
    });
  }

  /** array.new<T>, map.new<K, V> and matrix.new<T> need their type arguments. */
  private genericCall(
    name: string,
    typeArgs: TypeRef[],
    values: PineValue[],
  ): PineValue | undefined {
    if (!typeArgs.length) {
      return undefined;
    }
    const element = typeArgs[0]!.name;
    const naValue = NUMERIC_TYPES.has(element) ? NA : null;
    if (name === 'array.new') {
      const size = isNa(values[0] ?? NA) ? 0 : Math.max(0, num(values[0]));
      if (size > MAX_ELEMENTS) {
        return this.rt.error(`array.new: allocation exceeds ${MAX_ELEMENTS} elements`);
      }

      return new PineArray(
        Array.from({ length: size }, () =>
          values[1] === undefined ? naValue : values[1]!,
        ),
        element,
      );
    }
    if (name === 'map.new') {
      return new PineMap(element, typeArgs[1]?.name ?? 'float');
    }
    if (name === 'matrix.new') {
      const rows = isNa(values[0] ?? NA) ? 0 : num(values[0]);
      const columns = isNa(values[1] ?? NA) ? 0 : num(values[1]);
      if (rows * columns > MAX_ELEMENTS) {
        return this.rt.error(`matrix.new: allocation exceeds ${MAX_ELEMENTS} elements`);
      }

      return new PineMatrix(
        Array.from({ length: rows }, () =>
          Array.from({ length: columns }, () =>
            values[2] === undefined ? naValue : values[2]!,
          ),
        ),
        element,
      );
    }

    return undefined;
  }

  private typeMatches(value: PineValue | undefined, type?: TypeRef): boolean {
    if (!type || value === undefined || isNa(value)) {
      return true;
    }
    if (type.arraySuffix) {
      return value instanceof PineArray;
    }
    switch (type.name) {
      case 'int':
      case 'float':
        return typeof value === 'number';
      case 'bool':
        return typeof value === 'boolean';
      case 'string':
      case 'color':
        return typeof value === 'string';
      case 'array':
        return value instanceof PineArray;
      case 'map':
        return value instanceof PineMap;
      case 'matrix':
        return value instanceof PineMatrix;
      default:
        break;
    }
    if (value instanceof EnumValue) {
      return value.enumName === type.name;
    }
    if (value instanceof PineObject) {
      return (this.udtNames.get(value) ?? value.type) === type.name;
    }

    return false;
  }

  private callUser(
    declarations: FunctionDeclaration[],
    expression: CallExpression,
    frame: Frame,
    prefix: PineValue[],
  ): PineValue {
    const params = declarations[0]!.params.map((param) => param.name);
    const { values } = this.bindArguments(params, expression, frame, prefix);
    const declaration =
      declarations.length === 1
        ? declarations[0]!
        : (declarations.find(
            (candidate) =>
              values.length <= candidate.params.length &&
              candidate.params.every(
                (param, index) =>
                  (values[index] === undefined &&
                    (param.defaultValue || index >= values.length)) ||
                  this.typeMatches(values[index], param.type),
              ),
          ) ?? declarations[0]!);
    const instances = slot(
      frame.instance,
      expression,
      () => new Map<FunctionDeclaration, Instance>(),
    );
    const instance =
      instances.get(declaration) ??
      new Instance(
        `${frame.instance.path}/${this.analysis.orders.get(expression) ?? 0}.${declarations.indexOf(declaration)}`,
      );
    instances.set(declaration, instance);
    const scope = new Scope(this.globals);
    const inner: Frame = { instance, scope };
    declaration.params.forEach((param, index) => {
      let value = values[index];
      if (value === undefined) {
        value = param.defaultValue ? this.evaluate(param.defaultValue, inner) : NA;
      }
      const series = slot(instance, param, () => new Series());
      series.push(this.coerce(value, param.type));
      scope.set(param.name, series);
    });
    const previousSpan = this.rt.span;
    const result = this.block(declaration.body, inner, scope);
    this.rt.span = previousSpan;

    return result;
  }

  private typeCall(
    type: TypeDeclaration,
    method: string,
    expression: CallExpression,
    frame: Frame,
  ) {
    if (method === 'copy') {
      const [source] = expression.args.map((argument) =>
        this.evaluate(argument.value, frame),
      );

      return source instanceof PineObject ? this.copyObject(source) : null;
    }
    if (method !== 'new') {
      const user = this.methods.get(method);
      if (user) {
        return this.callUser(user, expression, frame, []);
      }

      return this.rt.error(
        `Could not find function '${type.name}.${method}'`,
        expression.callee.span,
      );
    }
    const names = type.fields.map((field) => field.name);
    const { values } = this.bindArguments(names, expression, frame, []);
    const fields = new Map<string, PineValue>();
    type.fields.forEach((field, index) => {
      let value = values[index];
      if (value === undefined) {
        value = field.defaultValue
          ? this.evaluate(field.defaultValue, {
              instance: frame.instance,
              scope: this.globals,
            })
          : NA;
      }
      fields.set(field.name, this.coerce(value, field.type));
    });
    const object = new PineObject('udt', fields);
    this.udtNames.set(object, type.name);

    return object;
  }

  private copyObject(source: PineObject): PineObject {
    const copy = new PineObject(source.type, new Map(source.fields));
    const name = this.udtNames.get(source);
    if (name) {
      this.udtNames.set(copy, name);
    }

    return copy;
  }
}

function compare(operator: string, a: number | string, b: number | string): boolean {
  switch (operator) {
    case '<':
      return a < b;
    case '>':
      return a > b;
    case '<=':
      return a <= b;
    case '>=':
      return a >= b;
    default:
      return false;
  }
}

/** Source-order positions of all calls and ordinals of input calls. */
function analyse(script: Script): Analysis {
  const calls: CallExpression[] = [];
  const visit = (value: unknown) => {
    if (!value || typeof value !== 'object') {
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(visit);

      return;
    }
    const node = value as { kind?: string };
    if (node.kind === 'call') {
      calls.push(node as CallExpression);
    }
    for (const [key, child] of Object.entries(node)) {
      if (key !== 'span' && key !== 'nameSpan' && key !== 'propertySpan') {
        visit(child);
      }
    }
  };
  visit(script.body);
  calls.sort((a, b) => a.span.line - b.span.line || a.span.column - b.span.column);
  const orders = new WeakMap<object, number>();
  const inputs = new WeakMap<object, number>();
  let inputCount = 0;
  calls.forEach((call, index) => {
    orders.set(call, index);
    const { callee } = call;
    const name =
      callee.kind === 'identifier'
        ? callee.name
        : callee.kind === 'member' && callee.object.kind === 'identifier'
          ? `${callee.object.name}.${callee.property}`
          : '';
    if (name === 'input' || name.startsWith('input.')) {
      inputs.set(call, inputCount);
      inputCount += 1;
    }
  });

  return {
    script,
    orders,
    inputs,
    integerDivision: annotateIntegerDivision(script),
    ...declaredNames(script),
  };
}

function declaredNames(script: Script): {
  declared: Set<string>;
  declarationCounts: Map<string, number>;
  assigned: Set<string>;
} {
  const counts = new Map<string, number>();
  const assigned = new Set<string>();
  const names = {
    add(name: string) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    },
  };
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      value.forEach(visit);

      return;
    }
    if (!value || typeof value !== 'object') {
      return;
    }
    const node = value as Record<string, unknown>;
    switch (node.kind) {
      case 'declaration':
        names.add(node.name as string);
        break;
      case 'tuple-declaration':
        (node.names as { name: string }[]).forEach((item) => names.add(item.name));
        break;
      case 'for':
        names.add(node.counter as string);
        break;
      case 'for-in':
        (node.names as string[]).forEach((name) => names.add(name));
        break;
      case 'function':
        (node.params as { name: string }[]).forEach((param) => names.add(param.name));
        break;
      case 'assignment': {
        let target = node.target as Record<string, unknown>;
        while (target.kind === 'member') {
          target = target.object as Record<string, unknown>;
        }
        if (target.kind === 'identifier') {
          assigned.add(target.name as string);
        }
        break;
      }
      default:
        break;
    }
    for (const [key, child] of Object.entries(node)) {
      if (child && typeof child === 'object' && !key.endsWith('pan')) {
        visit(child);
      }
    }
  };
  visit(script.body);

  return { declared: new Set(counts.keys()), declarationCounts: counts, assigned };
}

function jsonValue(value: PineValue): JsonValue {
  if (typeof value === 'number') {
    return Number.isNaN(value) ? null : value;
  }
  if (typeof value === 'string' || typeof value === 'boolean' || value === null) {
    return value;
  }

  return value instanceof EnumValue ? value.name : null;
}

function declarationOf(declaration: Interpreter['declaration']): PineDeclaration {
  const options = declaration?.options ?? {};
  const title = typeof options.title === 'string' ? options.title : '';
  const kind = declaration?.kind;
  const precision = num(options.precision);

  return {
    kind: kind === 'strategy' || kind === 'library' ? kind : 'indicator',
    title,
    shorttitle: typeof options.shorttitle === 'string' ? options.shorttitle : title,
    overlay: options.overlay === true,
    behind_chart: options.behind_chart !== false,
    ...(Number.isNaN(precision) ? {} : { precision }),
  };
}

function buildRunResult(
  version: PineVersion | null,
  diagnostics: PineDiagnostic[],
  interpreter: Interpreter,
  error: RunError | null,
  incremental?: IncrementalStats,
): IncrementalRunResult {
  const decl = declarationOf(interpreter.declaration);

  return {
    ok: !error,
    version,
    diagnostics,
    errors: error ? [error] : [],
    outputs: {
      ...interpreter.rt.out.export(decl),
      ...(interpreter.rt.strategy ? { strategy: interpreter.rt.strategy.export() } : {}),
    },
    decl,
    declarationOptions: Object.fromEntries(
      Object.entries(interpreter.declaration?.options ?? {}).map(([key, value]) => [
        key,
        jsonValue(value),
      ]),
    ),
    inputs: [...interpreter.rt.inputList.values()],
    needs: [...interpreter.needs.values()],
    warnings: [...interpreter.rt.warnings.values()],
    ...(incremental ? { incremental } : {}),
  };
}

/**
 * Stateful Pine runner that caches the compiled AST and a pre-tail runtime
 * checkpoint at bar `N - 1`, so live tick updates on bar `N - 1` or appending
 * bar `N` re-evaluate ONLY from the changed bar index instead of re-running
 * bars `0..N-2`. Falls back automatically to a full-history run whenever
 * source, inputs, metadata, datasets, or historical bars change, or when the
 * script uses features that cannot be safely checkpointed.
 */
export class IncrementalPineRunner {
  private compiled: {
    source: string;
    ok: boolean;
    version: PineVersion | null;
    diagnostics: PineDiagnostic[];
    analysis: Analysis | null;
  } | null = null;
  private checkpoint: IncrementalCheckpoint<InterpreterSnapshot> | null = null;
  private _lastStats: IncrementalStats | null = null;

  get lastStats(): IncrementalStats | null {
    return this._lastStats;
  }

  reset() {
    this.checkpoint = null;
    this._lastStats = null;
  }

  run(source: string, options: RunOptions): IncrementalRunResult {
    if (!this.compiled || this.compiled.source !== source) {
      const result = compilePine(source);
      this.compiled = {
        source,
        ok: result.ok,
        version: result.script.version,
        diagnostics: result.diagnostics,
        analysis: result.ok ? analyse(result.script) : null,
      };
      this.checkpoint = null;
    }
    if (!this.compiled.ok || !this.compiled.analysis) {
      this._lastStats = null;

      return {
        ok: false,
        version: this.compiled.version,
        diagnostics: this.compiled.diagnostics,
        errors: [],
        outputs: null,
        decl: null,
        declarationOptions: {},
        inputs: [],
        needs: [],
        warnings: [],
      };
    }

    const analysis = this.compiled.analysis;
    const totalBars = options.bars.t.length;
    const inputsKey = canonicalInputsKey(options.inputs);
    const metaKey = canonicalMetaKey(options.meta);
    const hasDatasets = Boolean(options.datasets && Object.keys(options.datasets).length > 0);
    const deadline = performance.now() + (options.timeoutMs ?? 30_000);

    const cp = this.checkpoint;
    const canResume =
      cp !== null &&
      !hasDatasets &&
      cp.source === source &&
      cp.inputsKey === inputsKey &&
      cp.metaKey === metaKey &&
      totalBars >= cp.checkpointBar + 1 &&
      barsPrefixEqual(cp.barsPrefix, options.bars, cp.checkpointBar);

    if (canResume) {
      const startBar = cp.checkpointBar;
      const interpreter = Interpreter.fromSnapshot(analysis, options, cp.snapshot);
      let error: RunError | null;

      if (totalBars > startBar + 1) {
        // One or more new bars appended: advance checkpoint to `totalBars - 1`.
        const nextCheckpointBar = totalBars - 1;
        interpreter.checkpointLimit = nextCheckpointBar;
        error = interpreter.runRange(startBar, nextCheckpointBar, deadline);
        if (!error && interpreter.canCheckpoint()) {
          this.checkpoint = {
            source,
            checkpointBar: nextCheckpointBar,
            barsPrefix: sliceBarsPrefix(options.bars, nextCheckpointBar),
            inputsKey,
            metaKey,
            snapshot: interpreter.captureSnapshot(nextCheckpointBar),
          };
        } else {
          this.checkpoint = null;
        }
        if (!error) {
          error = interpreter.runRange(nextCheckpointBar, totalBars, deadline);
        }
      } else {
        // Live tick update on the existing last bar (`totalBars === startBar + 1`).
        error = interpreter.runRange(startBar, totalBars, deadline);
      }

      const stats: IncrementalStats = {
        hit: true,
        barsExecuted: totalBars - startBar,
        totalBars,
        checkpointBar: this.checkpoint?.checkpointBar ?? -1,
      };
      this._lastStats = stats;

      return buildRunResult(
        this.compiled.version,
        this.compiled.diagnostics,
        interpreter,
        error,
        stats,
      );
    }

    // Full-history run (initial execution or fallback when inputs/history changed).
    const interpreter = new Interpreter(analysis, options);
    const nextCheckpointBar = totalBars >= 2 && !hasDatasets ? totalBars - 1 : -1;
    interpreter.checkpointLimit = nextCheckpointBar;
    let error: RunError | null;

    if (nextCheckpointBar > 0) {
      error = interpreter.runRange(0, nextCheckpointBar, deadline);
      if (!error && interpreter.canCheckpoint()) {
        this.checkpoint = {
          source,
          checkpointBar: nextCheckpointBar,
          barsPrefix: sliceBarsPrefix(options.bars, nextCheckpointBar),
          inputsKey,
          metaKey,
          snapshot: interpreter.captureSnapshot(nextCheckpointBar),
        };
      } else {
        this.checkpoint = null;
      }
      if (!error) {
        error = interpreter.runRange(nextCheckpointBar, totalBars, deadline);
      }
    } else {
      this.checkpoint = null;
      error = interpreter.runRange(0, totalBars, deadline);
    }

    const stats: IncrementalStats = {
      hit: false,
      barsExecuted: totalBars,
      totalBars,
      checkpointBar: this.checkpoint?.checkpointBar ?? -1,
    };
    this._lastStats = stats;

    return buildRunResult(
      this.compiled.version,
      this.compiled.diagnostics,
      interpreter,
      error,
      stats,
    );
  }
}

/** Compiles and runs a Pine Script v4/v5/v6 source over the given bars. */
export function runPine(source: string, options: RunOptions): RunResult {
  const compiled = compilePine(source);
  if (!compiled.ok) {
    return {
      ok: false,
      version: compiled.script.version,
      diagnostics: compiled.diagnostics,
      errors: [],
      outputs: null,
      decl: null,
      declarationOptions: {},
      inputs: [],
      needs: [],
      warnings: [],
    };
  }
  const interpreter = new Interpreter(analyse(compiled.script), options);
  const error = interpreter.runAll(performance.now() + (options.timeoutMs ?? 30_000));

  return buildRunResult(compiled.script.version, compiled.diagnostics, interpreter, error);
}
