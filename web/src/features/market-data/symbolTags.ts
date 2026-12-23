/**
 * Search tags for market symbols, shared by every symbol picker.
 *
 * Asset classes come from the source's category (broker path for MT5, contract
 * type for Binance) with a name fallback for brokers that use custom folders;
 * the instrument tag says what is actually traded (MT5 CFD, Binance spot or
 * perpetual); exchange sectors (TradFi, Meme, AI…) come from the source itself.
 * Selected tags combine with AND.
 */

export type MarketTagKind = 'class' | 'instrument' | 'sector';

export interface MarketTagOption {
  id: string;
  kind: MarketTagKind;
  /** i18n key for built-in tags; sectors/custom classes use `label`. */
  labelKey?: MarketTagLabelKey;
  label: string;
  count: number;
}

export type MarketTagLabelKey =
  | 'marketTagForex'
  | 'marketTagMetals'
  | 'marketTagCrypto'
  | 'marketTagIndices'
  | 'marketTagEnergy'
  | 'marketTagStocks'
  | 'marketTagCommodities'
  | 'marketTagCfd'
  | 'marketTagSpot'
  | 'marketTagPerpetual';

interface TaggableSymbol {
  id?: string;
  name: string;
  category?: string | null;
  source?: string | null;
  market?: string;
  tags?: readonly string[];
}

const CLASSES: Array<[string, MarketTagLabelKey]> = [
  ['metals', 'marketTagMetals'],
  ['forex', 'marketTagForex'],
  ['crypto', 'marketTagCrypto'],
  ['indices', 'marketTagIndices'],
  ['energy', 'marketTagEnergy'],
  ['stocks', 'marketTagStocks'],
  ['commodities', 'marketTagCommodities'],
];
const INSTRUMENTS: Array<[string, MarketTagLabelKey]> = [
  ['cfd', 'marketTagCfd'],
  ['spot', 'marketTagSpot'],
  ['perpetual', 'marketTagPerpetual'],
];
const LABEL_KEYS = new Map<string, MarketTagLabelKey>([...CLASSES, ...INSTRUMENTS]);
const CATEGORY_RULES: Array<[RegExp, string]> = [
  [/metal|gold|silver|bullion/, 'metals'],
  [/forex|^fx|currenc|majors|minors|exotic/, 'forex'],
  [/crypto|coin/, 'crypto'],
  [/indic|index/, 'indices'],
  [/energ|oil|gas/, 'energy'],
  [/stock|share|equit|cfd.?us|nasdaq|nyse/, 'stocks'],
  [/commod|agri|soft/, 'commodities'],
];
const CURRENCIES =
  'USD|EUR|GBP|JPY|AUD|NZD|CAD|CHF|SGD|HKD|NOK|SEK|DKK|PLN|CZK|HUF|TRY|ZAR|MXN|CNH';
const NAME_RULES: Array<[RegExp, string]> = [
  [/^(XAU|XAG|XPT|XPD|GOLD|SILVER|COPPER)/, 'metals'],
  [
    /^(BTC|ETH|SOL|XRP|LTC|DOGE|ADA|BNB|DOT|AVAX|LINK|TRX|TON|SHIB|BCH|XLM|UNI|PEPE)/,
    'crypto',
  ],
  [new RegExp(`^(${CURRENCIES})(${CURRENCIES})`), 'forex'],
  [
    /^(US30|US100|US500|USTEC|NAS|NDX|SPX|SP500|DJ|DOW|GER|DE30|DE40|DAX|UK100|FTSE|JP225|JPN|NIK|HK50|AUS200|FRA40|EU50|STOXX|ES35|VIX)/,
    'indices',
  ],
  [/^(WTI|BRENT|USOIL|UKOIL|XTI|XBR|XNG|NGAS|NATGAS|CL|BZ)/, 'energy'],
];
const PREFIXED = /^([a-z][a-z0-9-]{1,23}):/;
const cache = new WeakMap<object, string[]>();

function assetClass(symbol: TaggableSymbol): string | null {
  const category = (symbol.category ?? '').trim().toLocaleLowerCase();
  for (const [rule, tag] of CATEGORY_RULES) {
    if (category && rule.test(category)) {
      return tag;
    }
  }
  const name = symbol.name.toUpperCase();
  for (const [rule, tag] of NAME_RULES) {
    if (rule.test(name)) {
      return tag;
    }
  }

  return category && category !== 'other' ? category : null;
}

function instrument(symbol: TaggableSymbol): string | null {
  if (symbol.market === 'spot' || symbol.market === 'perpetual') {
    return symbol.market;
  }
  const source = symbol.source ?? PREFIXED.exec(symbol.id ?? '')?.[1] ?? 'mt5';

  return source === 'mt5' || source.startsWith('mt5-') ? 'cfd' : null;
}

/** Tag ids of one symbol: class, instrument, then `sector:<name>` entries. */
export function symbolTags(symbol: TaggableSymbol): string[] {
  const cached = cache.get(symbol);
  if (cached) {
    return cached;
  }
  const tags = new Set<string>();
  const kind = assetClass(symbol);
  if (kind) {
    tags.add(kind);
  }
  const traded = instrument(symbol);
  if (traded) {
    tags.add(traded);
  }
  for (const item of symbol.tags ?? []) {
    const text = item.trim();
    const id = text.toLocaleLowerCase();
    if (text && !LABEL_KEYS.has(id)) {
      tags.add(`sector:${text}`);
    }
  }
  const result = [...tags];
  cache.set(symbol, result);

  return result;
}

export function matchesMarketTags(
  symbol: TaggableSymbol,
  selected: readonly string[],
): boolean {
  if (!selected.length) {
    return true;
  }
  const tags = symbolTags(symbol);

  return selected.every((tag) => tags.includes(tag));
}

const MAX_SECTORS = 8;

/**
 * Tags present in `symbols`, with counts: classes and instruments in a fixed
 * order, then the most common exchange sectors. Single-value instrument rows
 * (every symbol is CFD) are omitted because they cannot narrow anything.
 */
export function marketTagOptions(symbols: readonly TaggableSymbol[]): MarketTagOption[] {
  const counts = new Map<string, number>();
  const labels = new Map<string, string>();
  for (const symbol of symbols) {
    for (const tag of symbolTags(symbol)) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    const category = symbol.category?.trim();
    const custom = assetClass(symbol);
    if (category && custom === category.toLocaleLowerCase()) {
      labels.set(custom, labels.get(custom) ?? category);
    }
  }
  const option = (id: string, kind: MarketTagKind): MarketTagOption => {
    const labelKey = LABEL_KEYS.get(id);
    const label = id.startsWith('sector:')
      ? id.slice('sector:'.length)
      : (labels.get(id) ?? id);

    return {
      id,
      kind,
      label,
      count: counts.get(id) ?? 0,
      ...(labelKey ? { labelKey } : {}),
    };
  };
  const known = new Set([...LABEL_KEYS.keys()]);
  const classes = [
    ...CLASSES.map(([id]) => id).filter((id) => counts.has(id)),
    ...[...counts.keys()]
      .filter((id) => !known.has(id) && !id.startsWith('sector:'))
      .sort((left, right) => left.localeCompare(right)),
  ].map((id) => option(id, 'class'));
  const instruments = INSTRUMENTS.map(([id]) => id).filter((id) => counts.has(id));
  const sectors = [...counts.entries()]
    .filter(([id, count]) => id.startsWith('sector:') && count >= 3)
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, MAX_SECTORS)
    .map(([id]) => option(id, 'sector'));

  return [
    ...classes,
    ...(instruments.length > 1 ? instruments.map((id) => option(id, 'instrument')) : []),
    ...sectors,
  ];
}
