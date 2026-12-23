import {
  snippetCompletion,
  type Completion,
  type CompletionContext,
} from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';

const functions = [
  ['indicator', 'title, overlay', 'indicator("${Title}", overlay=${true})'],
  ['plot', 'series, title, color', 'plot(${close}, "${Plot}", color=${color.blue})'],
  ['ta.sma', 'source, length'],
  ['ta.ema', 'source, length'],
  ['ta.rma', 'source, length'],
  ['ta.wma', 'source, length'],
  ['ta.rsi', 'source, length'],
  ['ta.atr', 'length'],
  ['ta.highest', 'source, length'],
  ['ta.lowest', 'source, length'],
  ['ta.crossover', 'source1, source2'],
  ['ta.crossunder', 'source1, source2'],
  ['ta.macd', 'source, fastlen, slowlen, siglen'],
  ['ta.stdev', 'source, length'],
  ['ta.vwap', 'source'],
  ['ta.pivothigh', 'leftbars, rightbars'],
  ['ta.pivotlow', 'leftbars, rightbars'],
  ['input.int', 'defval, title, minval, maxval'],
  ['input.float', 'defval, title, minval, maxval'],
  ['input.bool', 'defval, title'],
  ['input.string', 'defval, title, options'],
  ['input.color', 'defval, title'],
  ['input.source', 'defval, title'],
  ['request.security', 'symbol, timeframe, expression'],
  ['math.abs', 'number'],
  ['math.max', 'number1, number2'],
  ['math.min', 'number1, number2'],
  ['math.round', 'number'],
  ['math.sqrt', 'number'],
  ['str.tostring', 'value, format'],
  ['color.new', 'color, transparency'],
  ['color.rgb', 'red, green, blue'],
  ['label.new', 'x, y, text'],
  ['line.new', 'x1, y1, x2, y2'],
  ['box.new', 'left, top, right, bottom'],
  ['table.new', 'position, columns, rows'],
  ['table.cell', 'table_id, column, row, text'],
  ['array.new_float', 'size, initial_value'],
  ['array.push', 'id, value'],
  ['nz', 'source, replacement'],
] as const;

const options: Completion[] = [
  ...functions.map(([label, detail, snippet]) =>
    snippet
      ? snippetCompletion(snippet, { label, detail: `(${detail})`, type: 'function' })
      : { label, detail: `(${detail})`, type: 'function' },
  ),
  ...'open high low close volume time bar_index hl2 hlc3 ohlc4 true false na barstate.islast barstate.isconfirmed syminfo.tickerid timeframe.period color.blue color.red color.green color.orange color.white color.black'
    .split(' ')
    .map((label) => ({ label, type: 'variable' })),
  snippetCompletion('if ${condition}\n    ${expression}', {
    label: 'if',
    detail: 'conditional block',
    type: 'keyword',
  }),
  snippetCompletion('for ${i} = ${0} to ${10}\n    ${expression}', {
    label: 'for',
    detail: 'loop',
    type: 'keyword',
  }),
];

export function pineCompletions(context: CompletionContext) {
  const node = syntaxTree(context.state).resolveInner(context.pos, -1);
  if (/comment|string/i.test(node.name)) {
    return null;
  }
  const word = context.matchBefore(/[\w.]+/);
  if (!word && !context.explicit) {
    return null;
  }

  return { from: word?.from ?? context.pos, options, validFor: /^[\w.]*$/ };
}
