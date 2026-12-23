/**
 * Source-level upgrade of legacy Pine (versionless/v1–v4) syntax to the v5 dialect the
 * imported interpreter understands, plus the removed `transp` argument. It follows
 * TradingView's documented v4→v5 conversion rules. The stored source never changes:
 * this runs only in front of the compiler. Edits never add or remove line breaks, so
 * diagnostics keep the user's line numbers.
 */

type TokenKind = 'id' | 'num' | 'str' | 'color' | 'op' | 'nl' | 'comment';

interface Token {
  kind: TokenKind;
  text: string;
  start: number;
  end: number;
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

interface CallArg {
  name: string | null;
  /** Value span, trimmed. */
  start: number;
  end: number;
  /** Token index range of the whole argument. */
  first: number;
  last: number;
}

interface Call {
  /** Token index of the callee's last identifier. */
  name: number;
  open: number;
  close: number;
  args: CallArg[];
  commas: number[];
}

export interface PineUpgrade {
  source: string;
  /** Detected legacy version, or null when the source already uses v5+ syntax. */
  legacyVersion: number | null;
  changed: boolean;
  /** Tolerant mode only: v4 names that were renamed inside a v5/v6 source. */
  renamed?: string[];
}

export interface PineUpgradeOptions {
  /**
   * Repair mode for v5/v6 sources that still use v4 names (`study`, `security`, bare
   * `rsi`, `input(type=input.integer)`). TradingView rejects those names, so the
   * session applies this only after the unmodified source failed to compile.
   */
  tolerantV4Names?: boolean;
}

const OPS2 = ['==', '!=', '<=', '>=', ':=', '=>', '+=', '-=', '*=', '/=', '%='];

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const c = source[i]!;
    const start = i;
    if (c === '\n') {
      tokens.push({ kind: 'nl', text: c, start, end: ++i });
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r' || c === '﻿') {
      i++;
      continue;
    }
    if (c === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') {
        i++;
      }
      tokens.push({ kind: 'comment', text: source.slice(start, i), start, end: i });
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      while (i < source.length && /\w/.test(source[i]!)) {
        i++;
      }
      tokens.push({ kind: 'id', text: source.slice(start, i), start, end: i });
      continue;
    }
    if (/\d/.test(c) || (c === '.' && /\d/.test(source[i + 1] ?? ''))) {
      while (i < source.length && /[\d.]/.test(source[i]!)) {
        i++;
      }
      if (/[eE]/.test(source[i] ?? '') && /[\d+-]/.test(source[i + 1] ?? '')) {
        i += 2;
        while (i < source.length && /\d/.test(source[i]!)) {
          i++;
        }
      }
      tokens.push({ kind: 'num', text: source.slice(start, i), start, end: i });
      continue;
    }
    if (c === '"' || c === "'") {
      i++;
      while (i < source.length && source[i] !== c && source[i] !== '\n') {
        i += source[i] === '\\' ? 2 : 1;
      }
      i = Math.min(source.length, i + 1);
      tokens.push({ kind: 'str', text: source.slice(start, i), start, end: i });
      continue;
    }
    if (c === '#') {
      i++;
      while (i < source.length && /[0-9a-fA-F]/.test(source[i]!)) {
        i++;
      }
      tokens.push({ kind: 'color', text: source.slice(start, i), start, end: i });
      continue;
    }
    const two = source.slice(i, i + 2);
    const text = OPS2.includes(two) ? two : c;
    i += text.length;
    tokens.push({ kind: 'op', text, start, end: i });
  }

  return tokens;
}

const TA_FUNCTIONS = new Set(
  (
    'alma atr barssince bb bbw cci change cmo cog correlation cross crossover crossunder ' +
    'cum dev dmi ema falling highest highestbars hma kc kcw linreg lowest lowestbars macd ' +
    'median mfi mode mom percentile_linear_interpolation percentile_nearest_rank ' +
    'percentrank pivothigh pivotlow range rising rma roc rsi sar sma stdev stoch ' +
    'supertrend swma tr tsi valuewhen variance vwap vwma wma wpr'
  ).split(' '),
);
const MATH_FUNCTIONS = new Set(
  (
    'abs acos asin atan avg ceil cos exp floor log log10 max min pow random round sign ' +
    'sin sqrt sum tan todegrees toradians'
  ).split(' '),
);
const FUNCTION_RENAMES: Record<string, string> = {
  study: 'indicator',
  security: 'request.security',
  financial: 'request.financial',
  splits: 'request.splits',
  dividends: 'request.dividends',
  earnings: 'request.earnings',
  quandl: 'request.quandl',
  tostring: 'str.tostring',
  tonumber: 'str.tonumber',
  heikinashi: 'ticker.heikinashi',
  renko: 'ticker.renko',
  linebreak: 'ticker.linebreak',
  kagi: 'ticker.kagi',
  pointfigure: 'ticker.pointfigure',
  color: 'color.new',
};
const VARIABLE_RENAMES: Record<string, string> = {
  tr: 'ta.tr',
  obv: 'ta.obv',
  accdist: 'ta.accdist',
  iii: 'ta.iii',
  nvi: 'ta.nvi',
  pvi: 'ta.pvi',
  pvt: 'ta.pvt',
  wad: 'ta.wad',
  wvad: 'ta.wvad',
  vwap: 'ta.vwap',
  period: 'timeframe.period',
  interval: 'timeframe.multiplier',
  isintraday: 'timeframe.isintraday',
  isdaily: 'timeframe.isdaily',
  isweekly: 'timeframe.isweekly',
  ismonthly: 'timeframe.ismonthly',
  isdwm: 'timeframe.isdwm',
  isminutes: 'timeframe.isminutes',
  isseconds: 'timeframe.isseconds',
  tickerid: 'syminfo.tickerid',
  ticker: 'syminfo.ticker',
};
/** Members renamed between v4 and v5. */
const MEMBER_RENAMES: Record<string, string> = {
  'label.style_labeldown': 'label.style_label_down',
  'label.style_labelup': 'label.style_label_up',
  'input.integer': 'input.int',
  'input.resolution': 'input.timeframe',
};
/** v1/v2 bare constants, used only as values. */
const V2_VALUES: Record<string, string> = {
  n: 'bar_index',
  line: 'plot.style_line',
  stepline: 'plot.style_stepline',
  histogram: 'plot.style_histogram',
  cross: 'plot.style_cross',
  area: 'plot.style_area',
  columns: 'plot.style_columns',
  circles: 'plot.style_circles',
  solid: 'hline.style_solid',
  dotted: 'hline.style_dotted',
  dashed: 'hline.style_dashed',
};
for (const color of [
  'aqua',
  'black',
  'blue',
  'fuchsia',
  'gray',
  'green',
  'lime',
  'maroon',
  'navy',
  'olive',
  'orange',
  'purple',
  'red',
  'silver',
  'teal',
  'white',
  'yellow',
]) {
  V2_VALUES[color] = `color.${color}`;
}
const INPUT_TYPES: Record<string, string> = {
  integer: 'int',
  int: 'int',
  float: 'float',
  bool: 'bool',
  string: 'string',
  source: 'source',
  resolution: 'timeframe',
  symbol: 'symbol',
  session: 'session',
  color: 'color',
  time: 'time',
  price: 'price',
};
const SOURCES = new Set([
  'open',
  'high',
  'low',
  'close',
  'volume',
  'hl2',
  'hlc3',
  'ohlc4',
  'hlcc4',
]);
/** Positional index of the colour argument for functions that accepted `transp`. */
const TRANSP_COLOR_ARGS: Record<string, string[]> = {
  plot: ['2'],
  plotshape: ['4'],
  plotchar: ['4'],
  plotcandle: ['5'],
  plotbar: ['5'],
  bgcolor: ['0'],
  fill: ['2'],
  barcolor: ['0'],
  plotarrow: ['2:colorup', '3:colordown'],
};
/** v4 default transparency of colours without an explicit one. */
const LEGACY_DEFAULT_TRANSP: Record<string, number> = { bgcolor: 90, fill: 90 };
const VALUE_BEFORE = new Set([
  '=',
  ',',
  '(',
  '?',
  ':',
  '[',
  'and',
  'or',
  'not',
  '==',
  '!=',
]);
const VALUE_AFTER = new Set([',', ')', ':', '?', ']', '\n', 'and', 'or', '==', '!=']);

function detectVersion(source: string): number | null {
  const match = /^[ \t]*\/\/\s*@version\s*=\s*(\d+)/m.exec(source);

  return match ? Number(match[1]) : null;
}

/** Versionless scripts are v1 on TradingView unless they already use the v5 namespaces. */
function legacyVersion(source: string): number | null {
  const declared = detectVersion(source);
  if (declared != null) {
    return declared < 5 ? declared : null;
  }
  const code = source.replace(/\/\/.*$/gm, '');
  if (/\b(?:indicator|library)\s*\(|\b(?:ta|math|request|str)\.\w/.test(code)) {
    return null;
  }

  return /\b(?:study|strategy)\s*\(/.test(code) ? 1 : null;
}

function significant(tokens: Token[]) {
  return tokens.filter((token) => token.kind !== 'comment');
}

function parseCalls(tokens: Token[]): Call[] {
  const calls: Call[] = [];
  const stack: { open: number; call: Call | null }[] = [];
  const pushArg = (call: Call, from: number, to: number) => {
    if (from > to) {
      return;
    }
    let name: string | null = null;
    let valueFrom = from;
    while (valueFrom <= to && tokens[valueFrom]!.kind === 'nl') {
      valueFrom++;
    }
    if (
      tokens[valueFrom]?.kind === 'id' &&
      tokens[valueFrom + 1]?.kind === 'op' &&
      tokens[valueFrom + 1]!.text === '=' &&
      valueFrom + 1 < to
    ) {
      name = tokens[valueFrom]!.text;
      valueFrom += 2;
    }
    let valueTo = to;
    while (valueTo > valueFrom && tokens[valueTo]!.kind === 'nl') {
      valueTo--;
    }
    while (valueFrom < valueTo && tokens[valueFrom]!.kind === 'nl') {
      valueFrom++;
    }
    if (valueFrom > valueTo) {
      return;
    }
    call.args.push({
      name,
      start: tokens[valueFrom]!.start,
      end: tokens[valueTo]!.end,
      first: from,
      last: to,
    });
  };
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (token.kind !== 'op') {
      continue;
    }
    if (token.text === '(' || token.text === '[') {
      const previous = tokens[index - 1];
      const isCall =
        token.text === '(' &&
        previous?.kind === 'id' &&
        !['if', 'for', 'while', 'and', 'or', 'not', 'switch'].includes(previous.text);
      const call: Call | null = isCall
        ? { name: index - 1, open: index, close: -1, args: [], commas: [] }
        : null;
      stack.push({ open: index, call });
      continue;
    }
    if (token.text === ')' || token.text === ']') {
      const frame = stack.pop();
      if (frame?.call) {
        const { call } = frame;
        call.close = index;
        const from = call.commas.length ? call.commas.at(-1)! + 1 : call.open + 1;
        pushArg(call, from, index - 1);
        calls.push(call);
      }
      continue;
    }
    if (token.text === ',' && stack.length) {
      const frame = stack.at(-1)!;
      if (frame.call) {
        const { call } = frame;
        const from = call.commas.length ? call.commas.at(-1)! + 1 : call.open + 1;
        pushArg(call, from, index - 1);
        call.commas.push(index);
      }
    }
  }

  return calls;
}

/** Names the script itself declares: variables, functions, parameters and loop variables. */
function declaredNames(tokens: Token[]) {
  const names = new Set<string>();
  let depth = 0;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    const next = tokens[index + 1];
    if (token.kind === 'op') {
      if ('([{'.includes(token.text)) {
        depth++;
      } else if (')]}'.includes(token.text)) {
        depth = Math.max(0, depth - 1);
      }
      if (token.text === '=>' && tokens[index - 1]?.text === ')') {
        // f(a, b) => — the function name and its parameters.
        let open = index - 1;
        let level = 0;
        for (; open >= 0; open--) {
          if (tokens[open]!.text === ')') {
            level++;
          }
          if (tokens[open]!.text === '(') {
            level--;
          }
          if (level === 0) {
            break;
          }
        }
        if (tokens[open - 1]?.kind === 'id') {
          names.add(tokens[open - 1]!.text);
        }
        for (let param = open + 1; param < index - 1; param++) {
          const candidate = tokens[param]!;
          const after = tokens[param + 1]!;
          if (candidate.kind === 'id' && (after.text === ',' || after.text === ')')) {
            names.add(candidate.text);
          }
        }
      }
      if (
        (token.text === '=' || token.text === ':=') &&
        tokens[index - 1]?.text === ']'
      ) {
        for (let item = index - 2; item >= 0 && tokens[item]!.text !== '['; item--) {
          if (tokens[item]!.kind === 'id') {
            names.add(tokens[item]!.text);
          }
        }
      }
      continue;
    }
    if (
      token.kind === 'id' &&
      depth === 0 &&
      next?.kind === 'op' &&
      (next.text === '=' || next.text === ':=') &&
      tokens[index - 1]?.text !== '.'
    ) {
      names.add(token.text);
    }
  }

  return names;
}

function isColorAware(text: string) {
  return /color\.(?:new|rgb)|#[0-9a-fA-F]{8}\b/.test(text);
}

function inferInputType(defval: string): string | null {
  const value = defval.trim();
  if (/^["']/.test(value)) {
    return 'string';
  }
  if (/^(true|false)$/.test(value)) {
    return 'bool';
  }
  if (/^#[0-9a-fA-F]{6,8}$/.test(value) || /^color\.\w+$/.test(value)) {
    return 'color';
  }
  if (SOURCES.has(value)) {
    return 'source';
  }
  if (/^-?\d+$/.test(value)) {
    return 'int';
  }
  if (/^-?(\d+\.\d*|\.\d+|\d+e-?\d+)$/i.test(value)) {
    return 'float';
  }

  return null;
}

export function upgradePineSource(
  source: string,
  options: PineUpgradeOptions = {},
): PineUpgrade {
  const declaredVersion = detectVersion(source);
  const tolerant =
    options.tolerantV4Names === true && (declaredVersion == null || declaredVersion >= 5);
  const detected = legacyVersion(source);
  const legacy = detected ?? (tolerant ? 4 : null);
  const renamedNames = new Set<string>();
  const all = tokenize(source);
  const tokens = significant(all);
  const edits: Edit[] = [];
  const calls = parseCalls(tokens);
  const callByName = new Map(calls.map((call) => [call.name, call]));
  const declared = legacy != null ? declaredNames(tokens) : new Set<string>();
  const removed = new Set<number>();
  const text = (from: number, to: number) => source.slice(from, to);
  const remove = (from: number, to: number) => {
    // Keep line breaks so diagnostics still match the user's lines.
    edits.push({ start: from, end: to, text: text(from, to).replace(/[^\n]/g, '') });
  };
  const removeArg = (call: Call, argIndex: number) => {
    const arg = call.args[argIndex]!;
    const comma = argIndex > 0 ? call.commas[argIndex - 1] : call.commas[argIndex];
    if (comma == null) {
      remove(tokens[arg.first]!.start, tokens[arg.last]!.end);
    } else if (argIndex > 0) {
      remove(tokens[comma]!.start, tokens[arg.last]!.end);
    } else {
      remove(tokens[arg.first]!.start, tokens[comma]!.end);
    }
    removed.add(arg.first);
  };
  const calleeName = (call: Call) => {
    const parts = [tokens[call.name]!.text];
    for (let index = call.name - 1; index > 0; index -= 2) {
      if (tokens[index]!.text !== '.' || tokens[index - 1]!.kind !== 'id') {
        break;
      }
      parts.unshift(tokens[index - 1]!.text);
    }

    return parts.join('.');
  };

  for (const call of calls) {
    const name = calleeName(call);
    const base = tokens[call.name - 1]?.text === '.' ? null : name;

    // transp= was removed in v5: fold it into the colour, as TradingView's converter does.
    const transpIndex = call.args.findIndex((arg) => arg.name === 'transp');
    const colorArgs = TRANSP_COLOR_ARGS[name];
    if (
      base &&
      colorArgs &&
      (transpIndex >= 0 || (detected && LEGACY_DEFAULT_TRANSP[name]))
    ) {
      const transp =
        transpIndex >= 0
          ? text(call.args[transpIndex]!.start, call.args[transpIndex]!.end)
          : String(LEGACY_DEFAULT_TRANSP[name]);
      for (const spec of colorArgs) {
        const [position, named = 'color'] = spec.split(':');
        const positional = call.args.filter((arg) => arg.name == null);
        const target =
          call.args.find((arg) => arg.name === named) ?? positional[Number(position)];
        if (!target) {
          continue;
        }
        const value = text(target.start, target.end);
        if (transpIndex < 0 && isColorAware(value)) {
          continue;
        }
        edits.push({ start: target.start, end: target.start, text: 'color.new(' });
        edits.push({ start: target.end, end: target.end, text: `, ${transp})` });
      }
      if (transpIndex >= 0) {
        removeArg(call, transpIndex);
      }
    }
    if (legacy == null || !base) {
      continue;
    }

    if (name === 'input') {
      const typeIndex = call.args.findIndex((arg) => arg.name === 'type');
      let kind: string | null;
      if (typeIndex >= 0) {
        const value = text(call.args[typeIndex]!.start, call.args[typeIndex]!.end);
        kind = INPUT_TYPES[value.replace(/^input\./, '')] ?? null;
        if (kind) {
          removeArg(call, typeIndex);
        }
      } else {
        const defval =
          call.args.find((arg) => arg.name === 'defval') ??
          call.args.find((arg) => arg.name == null);
        kind = defval ? inferInputType(text(defval.start, defval.end)) : null;
      }
      if (kind) {
        const token = tokens[call.name]!;
        edits.push({ start: token.start, end: token.end, text: `input.${kind}` });
        renamedNames.add('input');
      }
      continue;
    }
    for (const arg of call.args) {
      if (removed.has(arg.first) || arg.name == null) {
        continue;
      }
      if (
        arg.name === 'resolution' &&
        (name === 'study' || name === 'security' || name === 'indicator')
      ) {
        const token = tokens[arg.first]!;
        edits.push({ start: token.start, end: token.end, text: 'timeframe' });
      } else if (arg.name === 'resolution_gaps' && name === 'study') {
        const token = tokens[arg.first]!;
        edits.push({ start: token.start, end: token.end, text: 'timeframe_gaps' });
      }
    }
    if (name === 'iff' && call.args.length === 3 && !declared.has('iff')) {
      const token = tokens[call.name]!;
      edits.push({ start: token.start, end: token.end, text: '' });
      edits.push({ ...span(tokens[call.commas[0]!]!), text: ' ?' });
      edits.push({ ...span(tokens[call.commas[1]!]!), text: ' :' });
    }
  }

  if (legacy != null) {
    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index]!;
      if (token.kind !== 'id' || declared.has(token.text)) {
        continue;
      }
      const previous = tokens[index - 1];
      const next = tokens[index + 1];
      if (previous?.text === '.') {
        continue;
      }
      if (next?.text === '.') {
        const member = `${token.text}.${tokens[index + 2]?.text}`;
        const renamed = MEMBER_RENAMES[member];
        if (renamed) {
          edits.push({ start: token.start, end: tokens[index + 2]!.end, text: renamed });
          renamedNames.add(member);
        }
        continue;
      }
      const isCall = callByName.has(index);
      const isArgName =
        next?.text === '=' && isCall === false && insideCall(tokens, index);
      if (isArgName) {
        continue;
      }
      let renamed: string | undefined;
      if (isCall) {
        if (TA_FUNCTIONS.has(token.text)) {
          renamed = `ta.${token.text}`;
        } else if (MATH_FUNCTIONS.has(token.text)) {
          renamed = `math.${token.text}`;
        } else if (token.text !== 'input') {
          renamed = FUNCTION_RENAMES[token.text];
        }
        if (token.text === 'color' && legacy > 2) {
          renamed = undefined;
        }
      } else {
        renamed = VARIABLE_RENAMES[token.text];
        if (
          !renamed &&
          legacy <= 2 &&
          V2_VALUES[token.text] &&
          VALUE_BEFORE.has(previous?.text ?? '') &&
          VALUE_AFTER.has(next?.text ?? '\n')
        ) {
          renamed = V2_VALUES[token.text];
        }
      }
      if (renamed) {
        edits.push({ start: token.start, end: token.end, text: renamed });
        renamedNames.add(token.text);
      }
    }
  }

  const finish = (output: string): PineUpgrade => {
    // v5 still accepts the deprecated `when=` argument; it runs on the renamed source.
    const rewritten =
      declaredVersion == null || declaredVersion <= 5 ? rewriteWhen(output) : output;
    const result: PineUpgrade = {
      source: rewritten,
      legacyVersion: detected,
      changed: rewritten !== source,
    };

    return tolerant ? { ...result, renamed: [...renamedNames].sort() } : result;
  };

  return finish(applyEdits(source, edits));
}

/** Order functions whose v4/v5 signature had the deprecated `when` argument. */
const WHEN_FUNCTIONS = new Set([
  'strategy.entry',
  'strategy.order',
  'strategy.exit',
  'strategy.close',
  'strategy.close_all',
  'strategy.cancel',
  'strategy.cancel_all',
]);

/**
 * `strategy.entry(..., when=cond)` becomes `(cond) ? strategy.entry(...) : na`, which
 * skips the order call on bars where `cond` is false exactly as `when` did. A multi-line
 * condition is joined onto one line while the removed argument keeps its line breaks,
 * so every statement stays on the user's line.
 */
export function rewriteWhen(source: string): string {
  if (!/\bwhen\s*=/.test(source)) {
    return source;
  }
  const tokens = significant(tokenize(source));
  const edits: Edit[] = [];
  for (const call of parseCalls(tokens)) {
    const start = call.name - 2;
    if (
      tokens[call.name - 1]?.text !== '.' ||
      tokens[start]?.text !== 'strategy' ||
      tokens[start - 1]?.text === '.'
    ) {
      continue;
    }
    const index = call.args.findIndex((arg) => arg.name === 'when');
    if (index < 0 || !WHEN_FUNCTIONS.has(`strategy.${tokens[call.name]!.text}`)) {
      continue;
    }
    const arg = call.args[index]!;
    const condition = source
      .slice(arg.start, arg.end)
      .replace(/[ \t]*\/\/[^\n]*/g, '')
      .replace(/\s*\n\s*/g, ' ');
    const comma = index > 0 ? call.commas[index - 1] : call.commas[index];
    const from = comma != null && index > 0 ? comma : arg.first;
    const to = comma != null && index === 0 ? comma : arg.last;
    const removedFrom = tokens[from]!.start;
    const removedTo = tokens[to]!.end;
    const callStart = tokens[start]!.start;
    const callEnd = tokens[call.close]!.end;
    edits.push(
      { start: callStart, end: callStart, text: `(${condition}) ? ` },
      {
        start: removedFrom,
        end: removedTo,
        // Keep the line breaks and the continuation indent of each following line.
        text: source
          .slice(removedFrom, removedTo)
          .split('\n')
          .map((segment, line) => (line ? /^[ \t]*/.exec(segment)![0] : ''))
          .join('\n'),
      },
      { start: callEnd, end: callEnd, text: ' : na' },
    );
  }

  return applyEdits(source, edits);
}

function applyEdits(source: string, edits: Edit[]) {
  if (!edits.length) {
    return source;
  }
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  let output = '';
  let cursor = 0;
  for (const edit of edits) {
    if (edit.start < cursor) {
      continue;
    }
    output += source.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }

  return output + source.slice(cursor);
}

function span(token: Token) {
  return { start: token.start, end: token.end };
}

function insideCall(tokens: Token[], index: number) {
  let level = 0;
  for (let cursor = index - 1; cursor >= 0; cursor--) {
    const text = tokens[cursor]!.text;
    if (text === ')' || text === ']') {
      level++;
    } else if (text === '(' || text === '[') {
      if (level === 0) {
        return text === '(';
      }
      level--;
    }
  }

  return false;
}
