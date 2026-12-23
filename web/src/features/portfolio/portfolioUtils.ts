import type { AssetHolding, PortfolioHistorySnapshot } from './types.ts';

export type NavTimeframe = '7D' | '30D' | '90D' | 'ALL';
export type NavBookMode = 'REAL' | 'PAPER';

export interface NavPoint {
  ts: number;
  nav: number;
  drawdownPct: number;
}

const DAY_MS = 86_400_000;

const TIMEFRAME_DAYS: Record<Exclude<NavTimeframe, 'ALL'>, number> = {
  '7D': 7,
  '30D': 30,
  '90D': 90,
};

export function safeNum(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

export function buildNavSeries(
  snapshots: readonly PortfolioHistorySnapshot[],
  mode: NavBookMode,
  timeframe: NavTimeframe,
): NavPoint[] {
  const validRaw: Array<{ ts: number; nav: number }> = [];

  for (const snap of snapshots) {
    if (!snap || typeof snap !== 'object') {
      continue;
    }
    const ts = Number(snap.asOfMs);
    const rawValue =
      mode === 'REAL' ? snap.realNetWorth : snap.virtualNetWorth;
    const nav = typeof rawValue === 'number' ? rawValue : Number(rawValue);
    if (!Number.isFinite(ts) || ts <= 0 || !Number.isFinite(nav)) {
      continue;
    }
    validRaw.push({ ts, nav });
  }

  if (validRaw.length === 0) {
    return [];
  }

  validRaw.sort((a, b) => a.ts - b.ts);

  const latestItem = validRaw[validRaw.length - 1];
  if (!latestItem) {
    return [];
  }
  const latestTs = latestItem.ts;
  const filtered =
    timeframe === 'ALL'
      ? validRaw
      : validRaw.filter(
          (item) => item.ts >= latestTs - TIMEFRAME_DAYS[timeframe] * DAY_MS,
        );

  const points: NavPoint[] = [];
  let runningPeak = Number.NEGATIVE_INFINITY;

  for (const item of filtered) {
    if (item.nav > runningPeak) {
      runningPeak = item.nav;
    }
    const dd =
      runningPeak > 0 && Number.isFinite(runningPeak)
        ? Math.min(0, ((item.nav - runningPeak) / runningPeak) * 100)
        : 0;
    points.push({
      ts: item.ts,
      nav: item.nav,
      drawdownPct: safeNum(dd, 0),
    });
  }

  return points;
}

const FORMULA_INJECTION_RE = /^[=+\-@\t\r]/;

export function escapeCsvCell(raw: unknown): string {
  if (raw === null || raw === undefined) {
    return '';
  }
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? String(raw) : '';
  }
  let text = String(raw);
  if (FORMULA_INJECTION_RE.test(text)) {
    text = `'${text}`;
  }
  if (/[",\n\r]/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`;
  }

  return text;
}

export function buildHoldingsCsv(holdings: readonly AssetHolding[]): string {
  const headers = [
    'Trade Mode',
    'Provider',
    'Account',
    'Asset Class',
    'Symbol',
    'Underlying',
    'Quantity',
    'Avg Entry Price',
    'Market Price',
    'Market Value',
    'Unrealized PnL',
    'Unrealized PnL %',
    'Allocation %',
    'Currency',
  ];

  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const h of holdings) {
    lines.push(
      [
        h.tradeMode,
        h.providerId,
        h.accountId,
        h.assetClass,
        h.symbol,
        h.underlying,
        h.quantity,
        h.avgEntryPrice,
        h.marketPrice,
        h.marketValue,
        h.unrealizedPnl,
        h.unrealizedPnlPct,
        h.allocationPct,
        h.currency,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }

  return lines.join('\r\n');
}

export function getLiquidationRisk(holding: AssetHolding): {
  atRisk: boolean;
  distancePct: number | null;
} {
  const liqPrice = Number(holding.extra?.liquidationPrice);
  const markPrice = Number(holding.marketPrice);
  if (
    !Number.isFinite(liqPrice) ||
    liqPrice <= 0 ||
    !Number.isFinite(markPrice) ||
    markPrice <= 0
  ) {
    return { atRisk: false, distancePct: null };
  }
  const distancePct = (Math.abs(markPrice - liqPrice) / markPrice) * 100;

  return {
    atRisk: distancePct <= 10,
    distancePct,
  };
}
