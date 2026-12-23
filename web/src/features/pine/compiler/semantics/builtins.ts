// ZoneTrading Pine compiler: built-in name catalogue per language version.
// Compiled from the public Pine Script v4/v5/v6 reference manuals.
import type { PineVersion } from '../syntax/ast.ts';

const words = (text: string) => text.trim().split(/\s+/);

/** Namespaces reachable with `ns.member` in v5 and v6. */
const MODERN_NAMESPACES = words(`
  ta math str array matrix map color input request strategy label line box table
  polyline linefill chart syminfo timeframe barstate session ticker runtime log plot
  hline shape location size position text font display xloc yloc extend format scale
  currency dayofweek order adjustment barmerge earnings dividends splits
  backadjustment settlement_as_close alert footprint volume_row
`);

/** Built-in series/constants usable without a namespace in v5 and v6. */
const MODERN_VARIABLES = words(`
  open high low close volume hl2 hlc3 ohlc4 hlcc4 time time_close time_tradingday
  timenow bar_index last_bar_index last_bar_time na year month weekofyear dayofmonth
  dayofweek hour minute second
`);

/** Global functions in v5 and v6 (namespaced functions live under MODERN_NAMESPACES). */
const MODERN_FUNCTIONS = words(`
  indicator strategy library plot plotshape plotchar plotarrow plotcandle plotbar
  hline fill bgcolor barcolor alert alertcondition nz na fixnan int float bool color
  string max_bars_back timestamp year month weekofyear dayofmonth dayofweek hour
  minute second time time_close input
`);

/** Type keywords that are also usable as names (casts, namespaces, type refs). */
const TYPE_NAMES = words(`
  int float bool color string label line box table linefill polyline array matrix map
  chart.point void
`);

const V4_VARIABLES = words(`
  open high low close volume hl2 hlc3 ohlc4 time time_close timenow bar_index na
  year month weekofyear dayofmonth dayofweek hour minute second accdist iii intraday
  isdaily isdwm ismonthly isweekly isintraday nvi obv pvi pvt tr vwap wad wvad
  syminfo timeframe barstate session interval period tickerid ticker n
`);

const V4_NAMESPACES = words(`
  color input label line box table array strategy syminfo timeframe barstate session
  shape location size position text font extend xloc yloc scale currency dayofweek
  plot hline format barmerge adjustment display order alert linefill
`);

const V4_FUNCTIONS = words(`
  study strategy plot plotshape plotchar plotarrow plotcandle plotbar hline fill
  bgcolor barcolor alertcondition alert nz na fixnan int float bool color string
  input security abs acos alma asin atan atr avg barssince bb bbw cci ceil change cmo
  cog correlation cos cross crossover crossunder cum dev dmi ema exp falling
  financial floor heikinashi highest highestbars hma iff kagi kc kcw linebreak linreg
  log log10 lowest lowestbars macd max median mfi min mom offset
  percentile_linear_interpolation percentile_nearest_rank percentrank pivothigh
  pivotlow pointfigure pow range renko rising rma roc round rsi sar sign sin sma sqrt
  stdev stoch sum supertrend swma tan tostring tsi valuewhen variance vwma wma wpr
  timestamp time time_close year month weekofyear dayofmonth dayofweek hour minute
  second max_bars_back tickerid splits dividends earnings label line box table
`);

/** v4 global names that moved under a namespace in v5. */
export const V5_MOVED: Record<string, string> = {
  study: 'indicator',
  security: 'request.security',
  tostring: 'str.tostring',
  iff: 'the ?: operator',
  tickerid: 'ticker.new',
  ...Object.fromEntries(
    words(`
      alma atr barssince bb bbw cci change cmo cog correlation cross crossover
      crossunder cum dev dmi ema falling highest highestbars hma kc kcw linreg lowest
      lowestbars macd median mfi mom percentile_linear_interpolation
      percentile_nearest_rank percentrank pivothigh pivotlow range rising rma roc rsi
      sar sma stdev stoch supertrend swma tsi valuewhen variance vwma wma wpr
    `).map((name) => [name, `ta.${name}`]),
  ),
  ...Object.fromEntries(
    words(`
      abs acos asin atan avg ceil cos exp floor log log10 max min pow round sign sin
      sqrt sum tan
    `).map((name) => [name, `math.${name}`]),
  ),
};

export interface BuiltinTable {
  version: PineVersion;
  names: Set<string>;
  functions: Set<string>;
}

const cache = new Map<PineVersion, BuiltinTable>();

export function builtinTable(version: PineVersion): BuiltinTable {
  const cached = cache.get(version);
  if (cached) {
    return cached;
  }
  const modern = version >= 5;
  const functions = new Set(modern ? MODERN_FUNCTIONS : V4_FUNCTIONS);
  const names = new Set([
    ...(modern ? MODERN_NAMESPACES : V4_NAMESPACES),
    ...(modern ? MODERN_VARIABLES : V4_VARIABLES),
    ...TYPE_NAMES,
    ...functions,
  ]);
  const table = { version, names, functions };
  cache.set(version, table);

  return table;
}

/** Declaration calls that make a script compilable. */
export function declarationFunctions(version: PineVersion): string[] {
  return version >= 5 ? ['indicator', 'strategy', 'library'] : ['study', 'strategy'];
}
