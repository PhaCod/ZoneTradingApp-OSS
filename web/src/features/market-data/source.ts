import { useEffect, useState } from 'react';

import { currentLocale } from '../../shared/i18n/useI18n.ts';
import { fetchMarketRoute } from './marketRoutes.ts';

/** Bare symbol ids belong to MT5; other sources use `<source>:<code>`. */
export const MT5_SOURCE = 'mt5';
export type MarketSourceId = string;
export type VolumeKind = 'tick' | 'real' | 'none';
const NAMED_MT5_SYMBOL = /^mt5-[a-z0-9]{1,16}:(.+)$/i;

export interface MarketSourceCapabilities {
  hasVolume: boolean;
  volumeKind: VolumeKind;
  hasBidAsk: boolean;
  hasTicks: boolean;
  hasDepth: boolean;
  hasFootprint: boolean;
  tradingSupported: boolean;
  paperSupported: boolean;
  timeframes: string[];
}

export interface MarketSource {
  id: MarketSourceId;
  label: string;
  status: 'available' | 'unavailable';
  capabilities?: MarketSourceCapabilities;
}

export interface MarketSourceOption {
  id: MarketSourceId;
  label: string;
  logoUrl?: string;
  sourceIds: string[];
}

export interface MarketCategoryOption {
  id: string;
  label: string;
}

export interface ServerSymbolDrawingIdentity {
  key: string;
  server: string;
  symbol: string;
  legacySymbols: string[];
}

interface MarketSymbolIdentityRow {
  id?: string;
  name: string;
  code?: string;
  source?: string | null;
  server?: string;
}

function isMt5IdentityRow(symbol: MarketSymbolIdentityRow): boolean {
  const source =
    symbol.source ??
    (symbol.id?.includes(':') ? symbol.id.slice(0, symbol.id.indexOf(':')) : MT5_SOURCE);

  return source === MT5_SOURCE || /^mt5-[a-z0-9]{1,16}$/i.test(source);
}

function serverSymbolCode(symbol: MarketSymbolIdentityRow): string {
  return (symbol.code?.trim() || marketSymbolCode(symbol.id || symbol.name)).trim();
}

/** Stable chart/drawing key while preserving the original symbol for market requests. */
export function serverSymbolDrawingIdentity(
  symbol: MarketSymbolIdentityRow | undefined,
  symbols: readonly MarketSymbolIdentityRow[],
): ServerSymbolDrawingIdentity | undefined {
  const server = symbol?.server?.trim();
  if (!symbol || !server || !isMt5IdentityRow(symbol)) {
    return undefined;
  }
  const serverKey = server.toLowerCase();
  const code = serverSymbolCode(symbol);
  if (!code) {
    return undefined;
  }
  const codeKey = code.toUpperCase();
  const aliases = new Set([code]);
  if (symbol.id) {
    aliases.add(symbol.id);
  }
  aliases.add(symbol.name);
  if (symbol.code) {
    aliases.add(symbol.code);
  }
  for (const candidate of symbols) {
    if (
      !candidate.server ||
      candidate.server.trim().toLowerCase() !== serverKey ||
      !isMt5IdentityRow(candidate) ||
      serverSymbolCode(candidate).toUpperCase() !== codeKey
    ) {
      continue;
    }
    if (candidate.id) {
      aliases.add(candidate.id);
    }
    aliases.add(candidate.name);
    if (candidate.code) {
      aliases.add(candidate.code);
    }
  }

  return {
    key: JSON.stringify(['mt5-server-symbol', serverKey, codeKey]),
    server,
    symbol: code,
    legacySymbols: [...aliases].filter(Boolean).sort(),
  };
}

/** Collapses duplicate MT5 instruments from terminals on the same server. */
export function dedupeServerSymbols<T extends MarketSymbolIdentityRow>(
  symbols: readonly T[],
  current?: string,
): T[] {
  const result: T[] = [];
  const indexes = new Map<string, number>();
  for (const symbol of symbols) {
    const server = symbol.server?.trim();
    const code = serverSymbolCode(symbol);
    if (!server || !code || !isMt5IdentityRow(symbol)) {
      result.push(symbol);
      continue;
    }
    const key = JSON.stringify([server.toLowerCase(), code.toUpperCase()]);
    const index = indexes.get(key);
    if (index === undefined) {
      indexes.set(key, result.length);
      result.push(symbol);
      continue;
    }
    const existing = result[index]!;
    if (
      current &&
      marketSymbolKey(symbol) === current &&
      marketSymbolKey(existing) !== current
    ) {
      result[index] = symbol;
    }
  }

  return result;
}

/** Core's id for the Vietnamese stock, index and VN30 futures feed. */
export const VN_STOCK_SOURCE = 'vn-stock';

/** Core's id for the Alpaca US Equities & ETFs market data feed. */
export const ALPACA_SOURCE = 'alpaca';

const KNOWN_SOURCE_LABELS: Readonly<Record<string, string>> = {
  okx: 'OKX',
  bybit: 'Bybit',
  bitget: 'Bitget',
  gate: 'Gate.io',
  alpaca: 'Alpaca US Equities',
};

export function marketSourceLabel(
  source: string | null | undefined,
  server?: string,
  sourceLabel?: string,
): string {
  const serverName = server?.trim();
  const label = sourceLabel?.trim();
  if (serverName) {
    return serverName;
  }
  if (source === VN_STOCK_SOURCE) {
    return currentLocale() === 'vi' ? 'Chứng khoán VN' : 'VN Stocks';
  }
  if (
    label &&
    label.toLocaleLowerCase() !== 'default' &&
    !/^mt5-[a-z0-9]{1,16}$/i.test(label)
  ) {
    return label;
  }
  const normalized = source?.trim().toLowerCase();
  if (normalized && normalized in KNOWN_SOURCE_LABELS) {
    return KNOWN_SOURCE_LABELS[normalized]!;
  }
  if (!source || source === MT5_SOURCE || source.startsWith('mt5-')) {
    return 'MT5';
  }

  return source || label || '';
}

/** Removes the internal per-instance MT5 prefix from user-facing symbol labels. */
export function marketSymbolCode(symbol: string): string {
  return NAMED_MT5_SYMBOL.exec(symbol)?.[1] ?? symbol;
}

export function marketSourceOptions(
  symbols: readonly {
    id?: string;
    source?: string | null;
    server?: string;
    sourceLabel?: string;
    logoUrl?: string;
  }[],
): MarketSourceOption[] {
  const sourceDetails = new Map<
    string,
    { server?: string; label?: string; logoUrl?: string }
  >();
  for (const symbol of symbols) {
    const id =
      symbol.source?.trim() ||
      (symbol.id?.includes(':')
        ? symbol.id.slice(0, symbol.id.indexOf(':'))
        : MT5_SOURCE);
    const current = sourceDetails.get(id) ?? {};
    sourceDetails.set(id, {
      server: current.server || symbol.server?.trim() || undefined,
      label: current.label || symbol.sourceLabel?.trim() || undefined,
      logoUrl: current.logoUrl || symbol.logoUrl,
    });
  }

  const options = new Map<string, MarketSourceOption>();
  for (const [id, details] of sourceDetails) {
    const groupId = details.server
      ? `server:${details.server.toLocaleLowerCase()}`
      : `source:${id}`;
    const current = options.get(groupId);
    if (current) {
      current.sourceIds.push(id);
      current.logoUrl ||= details.logoUrl;
      continue;
    }
    options.set(groupId, {
      id: groupId,
      label: marketSourceLabel(id, details.server, details.label),
      logoUrl: details.logoUrl,
      sourceIds: [id],
    });
  }

  return [...options.values()];
}

export function marketCategoryOptions(
  symbols: readonly { category?: string | null }[],
): MarketCategoryOption[] {
  const categories = new Map<string, string>();
  for (const symbol of symbols) {
    const label = symbol.category?.trim();
    if (label) {
      categories.set(
        label.toLocaleLowerCase(),
        categories.get(label.toLocaleLowerCase()) ?? label,
      );
    }
  }

  return [...categories.entries()]
    .map(([id, label]) => ({ id, label }))
    .sort((left, right) => left.label.localeCompare(right.label));
}

const PREFIXED = /^([a-z][a-z0-9-]{1,23}):(.+)$/;
const PROVIDER_ID = /^[a-z][a-z0-9-]{1,23}$/;

/** Mirrors Core: only registered non-MT5 prefixes are parsed. */
export function parseSymbolId(
  raw: string,
  registered: Iterable<MarketSourceId> = knownSourceIds,
): { source: MarketSourceId; code: string } {
  const match = PREFIXED.exec(raw);
  const prefix = match?.[1];
  if (match && prefix && prefix !== MT5_SOURCE && new Set(registered).has(prefix)) {
    return { source: prefix, code: match[2] ?? '' };
  }

  return { source: MT5_SOURCE, code: raw };
}

export function formatSymbolId(source: MarketSourceId, code: string): string {
  if (source === MT5_SOURCE) {
    return code;
  }
  if (!PROVIDER_ID.test(source)) {
    throw new Error(`Invalid market source: ${source}`);
  }

  return `${source}:${code}`;
}

/**
 * The value a chart/pane/watchlist selects. MT5 ids equal broker names, so
 * this is backward compatible; other sources need the prefixed id so data is
 * not routed to MT5 by its bare code.
 */
export function marketSymbolKey(symbol: { id?: string | null; name: string }): string {
  return symbol.id || symbol.name;
}

/** Matches a symbol row against a selected value (id, or legacy bare name). */
export function matchesMarketSymbol(
  symbol: { id?: string | null; name: string; source?: string | null },
  value: string | null | undefined,
): boolean {
  if (!value) {
    return false;
  }
  if (marketSymbolKey(symbol) === value) {
    return true;
  }

  // Bare names only identify MT5 rows; a bare `BTCUSDT` is never Binance.
  return (!symbol.source || symbol.source === MT5_SOURCE) && symbol.name === value;
}

/** Remember source ids seen in symbol payloads so prefixed ids parse correctly. */
export function rememberMarketSources(ids: Iterable<string | null | undefined>) {
  for (const id of ids) {
    if (id && id !== MT5_SOURCE && PROVIDER_ID.test(id)) {
      knownSourceIds.add(id);
    }
  }
}

/** Symbol metadata wins; otherwise the id grammar decides the source. */
export function symbolSource(
  symbol: string | { id?: string; name?: string; source?: string | null } | null,
): MarketSourceId {
  if (!symbol) {
    return MT5_SOURCE;
  }
  if (typeof symbol === 'string') {
    return parseSymbolId(symbol).source;
  }
  if (symbol.source) {
    return symbol.source;
  }

  return parseSymbolId(symbol.id ?? symbol.name ?? '').source;
}

/** Named MT5 workers support the same bounded history paging as the alias. */
/** Exchange sources whose footprint/depth Core records itself (/api/market routes). */
export function isExchangeOrderFlowSymbol(symbol: string): boolean {
  const prefix = PREFIXED.exec(symbol)?.[1];

  return prefix === 'binance' || prefix === 'binance-futures';
}

export function isMt5ChartSource(symbol: string): boolean {
  const prefix = PREFIXED.exec(symbol)?.[1];

  return !prefix || prefix === MT5_SOURCE || /^mt5-[a-z0-9]{1,16}$/.test(prefix);
}

/**
 * Footprint, liquidity heatmap and DOM need ticks or recorded trades. Bar-only
 * feeds (Vietnamese stocks) have neither, so those views never request them.
 */
export function hasOrderFlowSource(symbol: string): boolean {
  return isMt5ChartSource(symbol) || isExchangeOrderFlowSymbol(symbol);
}

/**
 * Client-side affordance only: Core's 409 source_not_tradable guard is the
 * authority. A named MT5 execution target can receive another MT5 feed's
 * symbol through Core's permission-checked mapping; feed capability is separate.
 */
export function isTradableSymbol(
  symbol:
    | string
    | { id?: string; name?: string; source?: string | null; tradable?: boolean }
    | null,
  instanceId?: string,
): boolean {
  const raw = typeof symbol === 'string' ? symbol : (symbol?.id ?? symbol?.name ?? '');
  const prefix = PREFIXED.exec(raw)?.[1];
  const source = typeof symbol === 'object' && symbol?.source ? symbol.source : prefix;
  if (
    instanceId &&
    /^[a-z0-9]{1,16}$/.test(instanceId) &&
    (source === `mt5-${instanceId}` || /^mt5-[a-z0-9]{1,16}$/.test(source ?? ''))
  ) {
    return true;
  }
  if (symbol && typeof symbol === 'object' && symbol.tradable === false) {
    return false;
  }
  // Until the source list loads, a prefixed id is not assumed to be MT5.
  if (
    !sourcesCache &&
    prefix &&
    prefix !== MT5_SOURCE &&
    !(symbol as { source?: string })?.source
  ) {
    return false;
  }

  return symbolSource(symbol) === MT5_SOURCE;
}

/** A different named MT5 feed needs the execution account's symbol mapping. */
export function needsTradeSymbolMapping(symbol: string, instanceId?: string): boolean {
  const source = PREFIXED.exec(symbol)?.[1];

  return (
    !!instanceId &&
    /^[a-z0-9]{1,16}$/.test(instanceId) &&
    /^mt5-[a-z0-9]{1,16}$/.test(source ?? '') &&
    source !== `mt5-${instanceId}`
  );
}

/** A broker's bare position symbol can match only its own instance chart feed. */
export function matchesTradingSymbol(
  brokerSymbol: string,
  chartSymbol: string,
  instanceId?: string,
  mappedSymbol?: string,
) {
  if (needsTradeSymbolMapping(chartSymbol, instanceId)) {
    return !!mappedSymbol && brokerSymbol === mappedSymbol;
  }

  return (
    brokerSymbol === chartSymbol ||
    (!!instanceId && chartSymbol === `mt5-${instanceId}:${brokerSymbol}`)
  );
}

const LEGACY_SOURCES: MarketSource[] = [
  { id: MT5_SOURCE, label: 'MetaTrader 5', status: 'available' },
];
let knownSourceIds = new Set<MarketSourceId>();
let sourcesCache: MarketSource[] | null = null;
let sourcesRequest: Promise<MarketSource[]> | null = null;

function validSource(value: unknown): value is MarketSource {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const item = value as Record<string, unknown>;

  return (
    typeof item.id === 'string' &&
    PROVIDER_ID.test(item.id) &&
    typeof item.label === 'string' &&
    (item.status === 'available' || item.status === 'unavailable')
  );
}

/** Fetch `/api/market/sources` once; concurrent callers share the request. */
export function loadMarketSources(): Promise<MarketSource[]> {
  if (sourcesCache) {
    return Promise.resolve(sourcesCache);
  }
  sourcesRequest ??= fetchMarketRoute('sources', undefined, { legacy: null })
    .then(async (response) => {
      if (!response) {
        return LEGACY_SOURCES;
      }
      if (!response.ok) {
        throw new Error(`Market sources request failed (${response.status})`);
      }
      const value: unknown = await response.json();
      const sources = Array.isArray(value) ? value.filter(validSource) : [];

      return sources.length ? sources : LEGACY_SOURCES;
    })
    .then((sources) => {
      sourcesCache = sources;
      knownSourceIds = new Set([...knownSourceIds, ...sources.map((item) => item.id)]);

      return sources;
    })
    .finally(() => {
      sourcesRequest = null;
    });

  return sourcesRequest;
}

export function useMarketSources() {
  const [sources, setSources] = useState<MarketSource[]>(sourcesCache ?? []);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void loadMarketSources()
      .then((value) => {
        if (active) {
          setSources(value);
        }
      })
      .catch((reason: unknown) => {
        if (active) {
          setError(
            reason instanceof Error ? reason.message : 'Market sources unavailable',
          );
        }
      });

    return () => {
      active = false;
    };
  }, []);

  return { sources, error };
}

export function resetMarketSourcesForTests() {
  sourcesCache = null;
  sourcesRequest = null;
  knownSourceIds = new Set();
}
