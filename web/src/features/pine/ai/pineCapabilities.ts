/**
 * Machine-readable reference of what ZoneTrading's Pine runtime compiles and runs.
 * Zone AI's prompts import this instead of restating Pine support by hand, and
 * tests/terminal/pine/capabilities.test.ts compiles every listed name so the list cannot
 * drift from the interpreter. Unsupported entries are exactly what fails today.
 */

const words = (text: string): readonly string[] => text.split(' ');

/** Built-in functions by namespace ('' = global). Every name compiles. */
export const PINE_FUNCTIONS: Readonly<Record<string, readonly string[]>> = {
  '': words(
    'alert alertcondition barcolor bgcolor bool box color dayofmonth dayofweek ' +
      'fill fixnan float hline hour indicator input int label library line ' +
      'linefill max_bars_back minute month na nz plot plotarrow plotbar ' +
      'plotcandle plotchar plotshape second strategy string table time ' +
      'time_close timestamp weekofyear year',
  ),
  array: words(
    'abs avg binary_search binary_search_leftmost binary_search_rightmost clear ' +
      'concat copy covariance every fill first from get includes indexof insert ' +
      'join last lastindexof max median min mode new new_bool new_box new_color ' +
      'new_float new_int new_label new_line new_linefill new_string new_table ' +
      'percentile_linear_interpolation percentile_nearest_rank percentrank pop ' +
      'push range remove reverse set shift size slice some sort sort_indices ' +
      'standardize stdev sum unshift variance',
  ),
  box: words(
    'copy delete get_bottom get_left get_right get_top new set_bgcolor ' +
      'set_border_color set_border_style set_border_width set_bottom ' +
      'set_bottom_right_point set_extend set_left set_lefttop set_right ' +
      'set_rightbottom set_text set_text_color set_text_font_family ' +
      'set_text_formatting set_text_halign set_text_size set_text_valign ' +
      'set_text_wrap set_top set_top_left_point set_xloc',
  ),
  'chart.point': words('copy from_index from_time new now'),
  color: words('b from_gradient g new r rgb t'),
  input: words(
    'bool color enum float int price session source string symbol text_area time ' +
      'timeframe',
  ),
  label: words(
    'copy delete get_text get_x get_y new set_color set_point set_size set_style ' +
      'set_text set_text_font_family set_text_formatting set_textalign ' +
      'set_textcolor set_tooltip set_x set_xloc set_xy set_y set_yloc',
  ),
  line: words(
    'copy delete get_price get_x1 get_x2 get_y1 get_y2 new set_color set_extend ' +
      'set_first_point set_second_point set_style set_width set_x1 set_x2 ' +
      'set_xloc set_xy1 set_xy2 set_y1 set_y2',
  ),
  linefill: words('delete get_line1 get_line2 new set_color'),
  log: words('error info warning'),
  map: words('clear contains copy get keys put put_all remove size values'),
  math: words(
    'abs acos asin atan avg ceil cos exp floor log log10 max min pow random ' +
      'round round_to_mintick sign sin sqrt sum tan todegrees toradians',
  ),
  matrix: words(
    'add_col add_row avg col columns concat copy det diff eigenvalues ' +
      'eigenvectors elements_count fill get inv is_antidiagonal is_antisymmetric ' +
      'is_binary is_diagonal is_identity is_square is_stochastic is_symmetric ' +
      'is_triangular is_zero kron max median min mode mult new pinv pow rank ' +
      'remove_col remove_row reshape reverse row rows set sort submatrix sum ' +
      'swap_columns swap_rows trace transpose',
  ),
  polyline: words('delete new'),
  request: words('currency_rate security security_lower_tf'),
  runtime: words('error'),
  str: words(
    'contains endswith format format_time length lower match pos repeat replace ' +
      'replace_all split startswith substring tonumber tostring trim upper',
  ),
  strategy: words(
    'cancel close close_all convert_to_account convert_to_symbol ' +
      'default_entry_qty entry exit order',
  ),
  'strategy.closedtrades': words(
    'commission entry_bar_index entry_comment entry_id entry_price entry_time ' +
      'exit_bar_index exit_comment exit_id exit_price exit_time max_drawdown ' +
      'max_drawdown_percent max_runup max_runup_percent profit profit_percent ' +
      'size',
  ),
  'strategy.opentrades': words(
    'commission entry_bar_index entry_comment entry_id entry_price entry_time ' +
      'max_drawdown max_drawdown_percent max_runup max_runup_percent profit ' +
      'profit_percent size',
  ),
  'strategy.risk': words(
    'allow_entry_in max_cons_loss_days max_drawdown max_intraday_filled_orders ' +
      'max_intraday_loss max_position_size',
  ),
  syminfo: words('prefix ticker'),
  ta: words(
    'alma atr barssince bb bbw cci change cmo cog correlation cross crossover ' +
      'crossunder cum dev dmi ema falling highest highestbars hma kc kcw linreg ' +
      'lowest lowestbars macd max median mfi min mode mom ' +
      'percentile_linear_interpolation percentile_nearest_rank percentrank ' +
      'pivot_point_levels pivothigh pivotlow range rci rising rma roc rsi sar ' +
      'sma stdev stoch supertrend swma tr tsi valuewhen variance vwap vwma wma ' +
      'wpr',
  ),
  table: words(
    'cell cell_set_bgcolor cell_set_height cell_set_text cell_set_text_color ' +
      'cell_set_text_font_family cell_set_text_formatting cell_set_text_halign ' +
      'cell_set_text_size cell_set_text_valign cell_set_tooltip cell_set_width ' +
      'clear delete merge_cells new set_bgcolor set_border_color ' +
      'set_border_width set_frame_color set_frame_width set_position',
  ),
  ticker: words(
    'heikinashi inherit kagi linebreak modify new pointfigure renko standard',
  ),
  timeframe: words('change from_seconds in_seconds'),
};

/** Built-in variables and constants commonly used by generated scripts. Every name compiles. */
export const PINE_VARIABLES: readonly string[] = words(
  'open high low close volume hl2 hlc3 ohlc4 hlcc4 time time_close time_tradingday ' +
    'bar_index last_bar_index last_bar_time timenow year month weekofyear dayofmonth ' +
    'dayofweek hour minute second na barstate.isfirst barstate.islast ' +
    'barstate.isconfirmed barstate.isnew barstate.ishistory barstate.isrealtime ' +
    'barstate.islastconfirmedhistory syminfo.ticker syminfo.tickerid syminfo.prefix ' +
    'syminfo.root syminfo.currency syminfo.basecurrency syminfo.mintick ' +
    'syminfo.pointvalue syminfo.timezone syminfo.session syminfo.type ' +
    'syminfo.description syminfo.minmove syminfo.pricescale syminfo.mincontract ' +
    'syminfo.volumetype syminfo.main_tickerid session.isfirstbar session.islastbar ' +
    'session.isfirstbar_regular session.islastbar_regular session.ismarket ' +
    'session.ispremarket session.ispostmarket chart.is_heikinashi chart.is_standard ' +
    'chart.is_renko chart.is_linebreak chart.is_kagi chart.is_pnf chart.is_range ' +
    'timeframe.period timeframe.multiplier timeframe.isintraday ' +
    'timeframe.isdaily timeframe.isweekly timeframe.ismonthly timeframe.isdwm ' +
    'timeframe.isminutes timeframe.isseconds timeframe.main_period ta.tr ta.obv ' +
    'ta.accdist ta.iii ta.nvi ta.pvi ta.pvt ta.wad ta.wvad ta.vwap ' +
    'strategy.position_size strategy.position_avg_price strategy.equity ' +
    'strategy.netprofit strategy.openprofit strategy.closedtrades strategy.opentrades ' +
    'strategy.wintrades strategy.losstrades strategy.initial_capital ' +
    'strategy.grossprofit strategy.grossloss strategy.max_drawdown ' +
    'strategy.max_drawdown_percent strategy.max_runup strategy.netprofit_percent ' +
    'strategy.eventrades strategy.avg_trade strategy.avg_winning_trade ' +
    'strategy.avg_losing_trade strategy.position_entry_name ' +
    'chart.bg_color chart.fg_color chart.left_visible_bar_time ' +
    'chart.right_visible_bar_time label.all line.all box.all table.all polyline.all ' +
    'linefill.all math.pi math.e math.phi math.rphi',
);

/** Constant namespaces available with their usual TradingView members. */
export const PINE_CONSTANT_NAMESPACES: readonly string[] = words(
  'color shape location size plot.style hline.style line.style label.style extend ' +
    'xloc yloc position text font display format scale order alert barmerge session ' +
    'currency dayofweek strategy.direction strategy.oca strategy.commission adjustment',
);

/** Language constructs the compiler accepts (v5 and v6). */
export const PINE_CONSTRUCTS: readonly string[] = [
  '//@version=5 and //@version=6 (preferred); v1-v4 sources are upgraded automatically',
  'indicator(), strategy() and library() declarations',
  'var and varip persistence; := reassignment; compound assignment (+=, -=, *=, /=, %=)',
  'if / else if / else, switch with and without a subject, ternary ?:',
  'for i = a to b [by step], for x in array, for [i, x] in array, while, break, continue',
  'history reference x[n] on series, na/nz/fixnan handling',
  'user functions with =>, multi-line bodies, default parameters and tuple returns [a, b]',
  'user-defined types (type), methods (method), enums (v6 enum) and generic collections',
  'array<T>, matrix<T>, map<K, V> with method-call syntax (arr.push(x))',
  'drawings: label, line, box, table, polyline, linefill with *.delete and *.all',
  'plot styles, plotshape, plotchar, plotarrow, plotcandle, plotbar, hline, fill, bgcolor, barcolor',
  'output arguments offset, show_last and display on plot/plotshape/plotchar/plotarrow/bgcolor/barcolor/plotcandle, plot trackprice and v6 plot linestyle (plot.linestyle_*)',
  'request.security in loops and with series string timeframes/symbols (v6 dynamic requests)',
  'negative array indices (array.get(a, -1) is the last element), if/switch/for used as expressions',
  'v5 and older divide two const int values as integers (9 / 2 == 4); v6 returns 4.5',
  'request.security (other symbols/timeframes, tuples), request.security_lower_tf',
  'request.security inside user functions whose parameters appear in the requested expression (htfMa(src, len, tf) => request.security(syminfo.tickerid, tf, ta.ema(src, len)))',
  'request.currency_rate through the FROMTO or inverse TOFROM pair of the chart data source',
  'indicator(timeframe="60", timeframe_gaps=true|false) runs the whole indicator on a higher timeframe of the chart symbol (like request.security with lookahead off); a timeframe at or below the chart one runs on the chart timeframe',
  'alert(), alertcondition(), log.info/warning/error, runtime.error',
  'strategy orders, exits, risk rules and closedtrades/opentrades reports',
  'v5 only: deprecated when= on strategy.entry/order/exit/close/close_all/cancel/cancel_all',
];

export interface PineUnsupported {
  name: string;
  reason: string;
  /** A statement that fails to compile for this reason (asserted by tests). */
  example: string;
}

/** Names that fail to compile, with the reason shown to the author. */
export const PINE_UNSUPPORTED: readonly PineUnsupported[] = [
  {
    name: 'request.earnings / request.dividends / request.splits / request.financial',
    reason: 'no fundamental data feed',
    example: 'x = request.earnings(syminfo.tickerid)',
  },
  {
    name: 'request.economic',
    reason: 'no economic data feed',
    example: 'x = request.economic("US", "GDP")',
  },
  {
    name: 'request.quandl / request.seed',
    reason: 'no external data feed',
    example: 'x = request.seed("seed_crypto_santiment", "BTC_SENTIMENT", close)',
  },
  {
    name: 'request.footprint, footprint.*, volume_row.*',
    reason: 'no tick volume-at-price data feed',
    example: 'fp = request.footprint(100)',
  },
  {
    name: 'import of TradingView user libraries',
    reason: 'only TradingView/ta is available; inline the needed functions instead',
    example: 'import someone/MyLib/1 as lib\nx = lib.f(close)',
  },
];

/**
 * Mistakes the Worker repairs automatically, only after the unmodified source fails and
 * only when the repaired text compiles. The result carries a warning because TradingView
 * rejects every one of them; generated code must not rely on these repairs.
 */
export const PINE_AUTO_REPAIRS: readonly string[] = [
  'Markdown fences and prose around the code, typographic quotes, non-ASCII spaces, literal \\n escapes',
  'two-space block indentation',
  'Pine v4 names under a v5/v6 header (study, security, bare ta/math functions, input(type=...))',
  'when= on strategy order calls under //@version=6',
  'C-style &&, ||, ! and /* */ comments; statement-ending semicolons',
  'null/None/True/False and a leading elif',
];

/** Resource limits enforced in the Worker. */
export const PINE_LIMITS = {
  sourceCharacters: 200_000,
  bars: 50_000,
  validationBars: 3_000,
  externalDatasets: 24,
  timeoutMs: 10_000,
  collectionElements: 100_000,
  inputs: 500,
} as const;

/**
 * Generation rules that avoid the failures the AI corpus records. Some are repaired
 * automatically with a warning (PINE_AUTO_REPAIRS), but TradingView rejects those forms,
 * so models should not rely on the repairs.
 */
export const PINE_AUTHORING_RULES: readonly string[] = [
  'Start with //@version=6 and indicator()/strategy(); return plain source without Markdown fences.',
  'Use ASCII quotes and ASCII spaces; indent blocks with 4 spaces; continuation lines with a non-multiple of 4.',
  'Use v5/v6 namespaces: ta.*, math.*, str.*, request.security, input.int/float/bool/string/source/color/timeframe.',
  'Never use v4 names (study, security, bare rsi/ema/sma/crossover, input(type=...)) or v6-removed when=.',
  'Pine is not C/JS/Python: use and/or/not, na, true/false, // comments and line breaks; never &&, ||, !, null, /* */ or semicolons.',
  'Call plot/plotshape/hline/fill/bgcolor only at global scope; use a conditional value or na instead of plotting inside if.',
  'Compute ta.* values at global scope on every bar (assign them to variables first); a ta.* call inside if/for only sees the bars where it runs.',
  'Every script must draw something visible: a plot, shape, colour, drawing object or strategy order.',
  'Guard array access with array.size() and ta values with na(); runtime errors stop the script.',
  'Keep drawings in var variables, update them, and delete old objects; default limits are 50 per type, max 500.',
  'Do not request fundamentals, economic data or footprint data; they are unavailable.',
];

export const PINE_CAPABILITIES = {
  preferredVersion: 6,
  acceptedVersions: [5, 6],
  functions: PINE_FUNCTIONS,
  variables: PINE_VARIABLES,
  constantNamespaces: PINE_CONSTANT_NAMESPACES,
  constructs: PINE_CONSTRUCTS,
  unsupported: PINE_UNSUPPORTED,
  autoRepairs: PINE_AUTO_REPAIRS,
  limits: PINE_LIMITS,
  rules: PINE_AUTHORING_RULES,
} as const;

/** Compact plain-text form for a model prompt (about 4 KB). */
export function pineCapabilityPrompt(): string {
  const functions = Object.entries(PINE_FUNCTIONS)
    .map(([namespace, names]) =>
      namespace ? `${namespace}.{${names.join(',')}}` : names.join(','),
    )
    .join('\n');

  return [
    'ZoneTrading Pine runtime (TradingView-compatible subset).',
    `Rules:\n- ${PINE_AUTHORING_RULES.join('\n- ')}`,
    `Constructs:\n- ${PINE_CONSTRUCTS.join('\n- ')}`,
    `Functions:\n${functions}`,
    `Variables: ${PINE_VARIABLES.join(',')}`,
    `Constant namespaces: ${PINE_CONSTANT_NAMESPACES.join(',')}`,
    `Unsupported:\n- ${PINE_UNSUPPORTED.map((entry) => `${entry.name}: ${entry.reason}`).join('\n- ')}`,
  ].join('\n\n');
}
