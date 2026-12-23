import { TrendingDown, TrendingUp } from 'lucide-react';
import { useMemo, useState } from 'react';

import { Button, Card, Chip } from '../../shared/ui/index.ts';
import {
  buildNavSeries,
  safeNum,
  type NavBookMode,
  type NavTimeframe,
} from './portfolioUtils.ts';
import type { PortfolioHistorySnapshot, ReportingCurrency } from './types.ts';

interface PortfolioNavChartProps {
  snapshots: PortfolioHistorySnapshot[];
  currency: ReportingCurrency;
  loading?: boolean;
}

const TIMEFRAMES: readonly NavTimeframe[] = ['7D', '30D', '90D', 'ALL'];

function fmtCoord(value: number): string {
  return safeNum(value, 0).toFixed(2);
}

function formatNavMoney(value: number, currency: ReportingCurrency): string {
  if (!Number.isFinite(value)) {
    return '—';
  }
  const isVnd = currency === 'VND';
  const formatted = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: isVnd ? 0 : 2,
    maximumFractionDigits: isVnd ? 0 : 2,
  }).format(value);

  return isVnd ? `${formatted} VND` : `$${formatted}`;
}

function formatShortDate(ts: number): string {
  if (!Number.isFinite(ts)) {
    return '—';
  }
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }

  return date.toISOString().slice(5, 10);
}

export function PortfolioNavChart({
  snapshots,
  currency,
  loading = false,
}: PortfolioNavChartProps) {
  const [mode, setMode] = useState<NavBookMode>('REAL');
  const [timeframe, setTimeframe] = useState<NavTimeframe>('30D');

  const points = useMemo(
    () => buildNavSeries(snapshots, mode, timeframe),
    [snapshots, mode, timeframe],
  );

  const metrics = useMemo(() => {
    const firstPoint = points[0];
    const lastPoint = points[points.length - 1];
    if (!firstPoint || !lastPoint) {
      return {
        latestNav: 0,
        periodReturnPct: 0,
        maxDrawdownPct: 0,
      };
    }
    const first = firstPoint.nav;
    const latest = lastPoint.nav;
    const periodReturnPct =
      first > 0 && Number.isFinite(first)
        ? safeNum(((latest - first) / first) * 100, 0)
        : 0;
    const maxDrawdownPct = points.reduce(
      (minDd, pt) => Math.min(minDd, safeNum(pt.drawdownPct, 0)),
      0,
    );

    return {
      latestNav: latest,
      periodReturnPct,
      maxDrawdownPct,
    };
  }, [points]);

  const svgGeometry = useMemo(() => {
    const width = 760;
    const equityHeight = 160;
    const ddHeight = 64;
    const padX = 16;
    const padY = 14;
    const plotW = width - padX * 2;
    const eqPlotH = equityHeight - padY * 2;
    const ddPlotH = ddHeight - 16;

    if (points.length === 0) {
      return null;
    }

    const navValues = points.map((p) => p.nav);
    const minNav = Math.min(...navValues);
    const maxNav = Math.max(...navValues);
    const navSpan = maxNav - minNav;

    const minDd = Math.min(...points.map((p) => p.drawdownPct), -1);
    const ddSpan = Math.abs(minDd) > 0 ? Math.abs(minDd) : 1;

    const xFor = (idx: number): number => {
      if (points.length <= 1) {
        return padX + plotW / 2;
      }

      return padX + (idx / (points.length - 1)) * plotW;
    };

    const yForNav = (nav: number): number => {
      if (navSpan <= 0 || !Number.isFinite(navSpan)) {
        return padY + eqPlotH / 2;
      }

      return padY + (1 - (nav - minNav) / navSpan) * eqPlotH;
    };

    const yForDd = (dd: number): number => {
      const clamped = Math.min(0, safeNum(dd, 0));

      return 6 + (Math.abs(clamped) / ddSpan) * ddPlotH;
    };

    const eqCoords = points.map((pt, idx) => ({
      x: safeNum(xFor(idx), padX),
      y: safeNum(yForNav(pt.nav), padY),
    }));

    const ddCoords = points.map((pt, idx) => ({
      x: safeNum(xFor(idx), padX),
      y: safeNum(yForDd(pt.drawdownPct), 6),
    }));

    const firstEq = eqCoords[0];
    const lastEq = eqCoords[eqCoords.length - 1];
    const firstDd = ddCoords[0];
    const lastDd = ddCoords[ddCoords.length - 1];
    const firstPt = points[0];
    const lastPt = points[points.length - 1];
    if (!firstEq || !lastEq || !firstDd || !lastDd || !firstPt || !lastPt) {
      return null;
    }

    const equityLinePath = eqCoords
      .map((c, idx) => `${idx === 0 ? 'M' : 'L'}${fmtCoord(c.x)},${fmtCoord(c.y)}`)
      .join(' ');

    const baselineY = equityHeight - padY;
    const equityAreaPath = `${equityLinePath} L${fmtCoord(lastEq.x)},${fmtCoord(baselineY)} L${fmtCoord(firstEq.x)},${fmtCoord(baselineY)} Z`;

    const ddLinePath = ddCoords
      .map((c, idx) => `${idx === 0 ? 'M' : 'L'}${fmtCoord(c.x)},${fmtCoord(c.y)}`)
      .join(' ');

    const ddAreaPath = `M${fmtCoord(firstDd.x)},6 ${ddCoords
      .map((c) => `L${fmtCoord(c.x)},${fmtCoord(c.y)}`)
      .join(' ')} L${fmtCoord(lastDd.x)},6 Z`;

    return {
      width,
      equityHeight,
      ddHeight,
      equityLinePath,
      equityAreaPath,
      ddLinePath,
      ddAreaPath,
      lastPoint: lastEq,
      firstDate: formatShortDate(firstPt.ts),
      lastDate: formatShortDate(lastPt.ts),
    };
  }, [points]);

  const isPositive = metrics.periodReturnPct >= 0;

  return (
    <Card
      title="NAV Equity & Drawdown Curve"
      description="Strict REAL vs PAPER Net Worth trajectory with underwater drawdown tracking"
    >
      <div
        className="flex flex-col gap-4"
        data-testid="portfolio-nav-chart"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Strict REAL vs PAPER Toggle */}
          <div
            role="group"
            aria-label="NAV book mode selector"
            className="inline-flex items-center gap-1.5"
          >
            <Button
              type="button"
              size="sm"
              variant={mode === 'REAL' ? 'primary' : 'outline'}
              data-testid="nav-mode-real"
              onPress={() => setMode('REAL')}
            >
              REAL Only
            </Button>
            <Button
              type="button"
              size="sm"
              variant={mode === 'PAPER' ? 'primary' : 'outline'}
              data-testid="nav-mode-paper"
              onPress={() => setMode('PAPER')}
            >
              PAPER / Demo
            </Button>
          </div>

          {/* Timeframe Chips */}
          <div
            role="group"
            aria-label="NAV timeframe selector"
            className="inline-flex items-center gap-1"
          >
            {TIMEFRAMES.map((tf) => (
              <Button
                key={tf}
                type="button"
                size="sm"
                variant={timeframe === tf ? 'primary' : 'outline'}
                data-testid={`nav-tf-${tf}`}
                onPress={() => setTimeframe(tf)}
              >
                {tf}
              </Button>
            ))}
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Chip color={mode === 'REAL' ? 'danger' : 'default'}>
            {mode === 'REAL' ? 'REAL BOOK' : 'PAPER BOOK'}
          </Chip>
          <span data-testid="nav-latest-value">
            <Chip color="accent">
              NAV: {points.length > 0 ? formatNavMoney(metrics.latestNav, currency) : '—'}
            </Chip>
          </span>
          <Chip color={isPositive ? 'success' : 'danger'}>
            {isPositive ? (
              <TrendingUp size={12} aria-hidden="true" />
            ) : (
              <TrendingDown size={12} aria-hidden="true" />
            )}
            <span>
              Return:{' '}
              {points.length > 0
                ? `${isPositive ? '+' : ''}${metrics.periodReturnPct.toFixed(2)}%`
                : '—'}
            </span>
          </Chip>
          <span data-testid="nav-max-drawdown">
            <Chip color={metrics.maxDrawdownPct <= -10 ? 'danger' : 'warning'}>
              Max DD: {points.length > 0 ? `${metrics.maxDrawdownPct.toFixed(2)}%` : '—'}
            </Chip>
          </span>
          <span className="text-[11px] text-[var(--muted)]">
            {points.length} snapshot{points.length === 1 ? '' : 's'}
          </span>
        </div>

        {/* Chart Area */}
        {loading && points.length === 0 ? (
          <div
            data-testid="nav-chart-loading"
            className="rounded-lg border border-dashed border-[var(--border)] p-8 text-center text-xs text-[var(--muted)]"
          >
            Loading NAV history snapshots...
          </div>
        ) : !svgGeometry ? (
          <div
            data-testid="nav-chart-empty"
            className="rounded-lg border border-dashed border-[var(--border)] p-8 text-center text-xs text-[var(--muted)]"
          >
            No valid {mode} NAV snapshots available for the {timeframe} window yet.
            Snapshots are recorded automatically as your portfolio syncs.
          </div>
        ) : (
          <div className="space-y-2">
            {/* Equity Curve SVG */}
            <div className="rounded-lg border border-[var(--border)] bg-[var(--background)]/40 p-2">
              <svg
                viewBox={`0 0 ${svgGeometry.width} ${svgGeometry.equityHeight}`}
                className="h-40 w-full overflow-visible"
                role="img"
                aria-label={`${mode} NAV equity curve for ${timeframe}`}
                data-testid="nav-equity-svg"
              >
                <path
                  d={svgGeometry.equityAreaPath}
                  fill={mode === 'REAL' ? 'rgba(16, 185, 129, 0.14)' : 'rgba(56, 189, 248, 0.14)'}
                />
                <path
                  d={svgGeometry.equityLinePath}
                  fill="none"
                  stroke={mode === 'REAL' ? '#10b981' : '#38bdf8'}
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <circle
                  cx={fmtCoord(svgGeometry.lastPoint.x)}
                  cy={fmtCoord(svgGeometry.lastPoint.y)}
                  r="3.5"
                  fill={mode === 'REAL' ? '#10b981' : '#38bdf8'}
                />
              </svg>
              <div className="mt-1 flex items-center justify-between px-2 text-[10px] text-[var(--muted)]">
                <span>{svgGeometry.firstDate}</span>
                <span>{svgGeometry.lastDate}</span>
              </div>
            </div>

            {/* Drawdown Sub-Chart SVG */}
            <div className="rounded-lg border border-[var(--border)] bg-[var(--background)]/40 p-2">
              <div className="mb-1 flex items-center justify-between px-1 text-[10px] text-[var(--muted)]">
                <span>Underwater Drawdown (%)</span>
                <span>Worst: {metrics.maxDrawdownPct.toFixed(2)}%</span>
              </div>
              <svg
                viewBox={`0 0 ${svgGeometry.width} ${svgGeometry.ddHeight}`}
                className="h-16 w-full overflow-visible"
                role="img"
                aria-label={`${mode} drawdown curve for ${timeframe}`}
                data-testid="nav-drawdown-svg"
              >
                <line
                  x1="16"
                  y1="6"
                  x2={String(svgGeometry.width - 16)}
                  y2="6"
                  stroke="currentColor"
                  strokeOpacity="0.2"
                  strokeDasharray="3 3"
                />
                <path
                  d={svgGeometry.ddAreaPath}
                  fill="rgba(244, 63, 94, 0.18)"
                />
                <path
                  d={svgGeometry.ddLinePath}
                  fill="none"
                  stroke="#f43f5e"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}
