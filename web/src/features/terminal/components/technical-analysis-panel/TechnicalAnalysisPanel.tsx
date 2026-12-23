import { memo, useMemo, useState } from 'react';
import { ChartNoAxesCombined } from 'lucide-react';

import {
  calculateAnalysis,
  summarize,
  type AnalysisCandle,
  type Reading,
} from './analysis.ts';

import { useOverlayScrollbar } from '../../../../shared/ui/scroll-area/useOverlayScrollbar.ts';

import { Button, Tooltip } from '../../../../shared/ui/index.ts';

import { PanelState } from '../panel-state/PanelState.tsx';

import { useCandles } from '../../services/queries.ts';
import { useTradingStore } from '../../services/store/store.tsx';
import type { Timeframe } from '../../pages/trading/constants.ts';
import { useTerminalText } from '../../i18n/useTerminalText.ts';

import './technical-analysis-panel.css';

const ANALYSIS_TIMEFRAMES = [
  { label: 'M1', value: '1m' },
  { label: 'M5', value: '5m' },
  { label: 'M15', value: '15m' },
  { label: 'M30', value: '30m' },
  { label: 'H1', value: '1h' },
  { label: 'H4', value: '4h' },
  { label: 'D1', value: '1d' },
  { label: 'W1', value: '1w' },
] as const satisfies readonly {
  label: string;
  value: Timeframe;
}[];

const CANDLE_LIMIT = 500;

const EMPTY_CANDLES: readonly AnalysisCandle[] = [];

type Props = {
  symbol: string;
  timeframe: Timeframe;
  candles: readonly AnalysisCandle[];
  digits?: number;
  loading?: boolean;
  error?: string | null;
  isReplaying?: boolean;
};

type AnalysisContentProps = {
  candles: readonly AnalysisCandle[];
  digits: number;
  loading?: boolean;
  error?: string | null;
};

/* ========================================
   Signal counts
   ======================================== */

function Counts({ rows }: { rows: readonly Reading[] }) {
  const text = useTerminalText();
  const { buy, neutral, sell } = summarize(rows);

  return (
    <div className="ta-counts">
      <span data-signal="Sell">
        {text('Sell')} <b>{sell}</b>
      </span>

      <span data-signal="Neutral">
        {text('Neutral')} <b>{neutral}</b>
      </span>

      <span data-signal="Buy">
        {text('Buy')} <b>{buy}</b>
      </span>
    </div>
  );
}

/* ========================================
   Indicator table
   ======================================== */

function IndicatorTable({
  title,
  rows,
  digits,
}: {
  title: string;
  rows: readonly Reading[];
  digits: number;
}) {
  const text = useTerminalText();

  return (
    <section className="ta-group">
      <h4>{text(title)}</h4>

      <Counts rows={rows} />

      <table aria-label={text(title)}>
        <thead>
          <tr>
            <th scope="col">{text('Indicator')}</th>
            <th scope="col">{text('Value')}</th>
            <th scope="col">{text('Signal')}</th>
          </tr>
        </thead>

        <tbody>
          {rows.map((row) => (
            <tr key={row.name}>
              <td>{row.name}</td>

              <td>
                {row.value === null ? '—' : row.value.toFixed(row.digits ?? digits)}
              </td>

              <td data-signal={row.signal ?? undefined}>{row.signal ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/* ========================================
   Analysis content

   Chỉ chịu trách nhiệm tính indicator
   và hiển thị kết quả.
   ======================================== */

const AnalysisContent = memo(function AnalysisContent({
  candles,
  digits,
  loading = false,
  error,
}: AnalysisContentProps) {
  const text = useTerminalText();
  const result = useMemo(
    () => (loading || error ? null : calculateAnalysis(candles)),
    [candles, loading, error],
  );

  const summary = result?.summary;

  const allRows = useMemo(
    () => (result ? [...result.oscillators, ...result.averages] : []),
    [result],
  );

  if (loading) {
    return (
      <PanelState
        loading
        title={text('Loading chart data')}
      />
    );
  }

  if (error) {
    return (
      <PanelState
        error
        icon={ChartNoAxesCombined}
        title={text('Analysis unavailable')}
        description={error}
      />
    );
  }

  if (!result || !summary?.total) {
    return (
      <PanelState
        icon={ChartNoAxesCombined}
        title={text('Not enough candle data')}
        description={text('Load more chart history to calculate indicators.')}
      />
    );
  }

  const tone =
    summary.label === 'No data' || summary.label === 'Neutral'
      ? 'Neutral'
      : summary.score > 0
        ? 'Buy'
        : 'Sell';

  return (
    <>
      <section className="ta-summary">
        <div className="ta-summary-heading">
          <span>{text('Summary')}</span>

          <span>
            {summary.total} / {allRows.length} {text('signals')}
          </span>
        </div>

        <strong
          className="ta-rating"
          data-signal={tone}
        >
          {text(summary.label)}
        </strong>

        <div
          className="ta-meter"
          aria-hidden="true"
        >
          <span
            className="ta-meter-marker"
            style={{
              left: `${Math.max(1, Math.min(99, (summary.score + 1) * 50))}%`,
            }}
          />
        </div>

        <div className="ta-meter-labels">
          <span>{text('Sell')}</span>
          <span>{text('Neutral')}</span>
          <span>{text('Buy')}</span>
        </div>

        <Counts rows={allRows} />
      </section>

      <IndicatorTable
        title="Oscillators"
        rows={result.oscillators}
        digits={digits}
      />

      <IndicatorTable
        title="Moving Averages"
        rows={result.averages}
        digits={digits}
      />
    </>
  );
});

/* ========================================
   Independent timeframe

   Component này chỉ mount khi TF Analysis
   khác TF của chart chính.
   ======================================== */

function IndependentAnalysis({
  symbol,
  timeframe,
  digits,
}: {
  symbol: string;
  timeframe: Timeframe;
  digits: number;
}) {
  const replayVersion = useTradingStore((state) => state.replayVersion);

  const { data, isPending, isPlaceholderData, error } = useCandles(
    symbol,
    timeframe,
    CANDLE_LIMIT,
    replayVersion,
  );

  return (
    <AnalysisContent
      candles={data ?? EMPTY_CANDLES}
      digits={digits}
      loading={isPending || isPlaceholderData}
      error={error?.message}
    />
  );
}

/* ========================================
   Technical Analysis Panel
   ======================================== */

export const TechnicalAnalysisPanel = memo(function TechnicalAnalysisPanel({
  symbol,
  timeframe,
  candles,
  digits = 3,
  loading = false,
  error,
  isReplaying = false,
}: Props) {
  const text = useTerminalText();
  const scrollbar = useOverlayScrollbar();

  // null = tự động đồng bộ với chart chính.
  const [selectedTimeframe, setSelectedTimeframe] = useState<Timeframe | null>(null);

  const analysisTimeframe = selectedTimeframe ?? timeframe;

  const useChartData = analysisTimeframe === timeframe;

  const precision = Math.max(
    0,
    Math.min(10, Math.trunc(Number.isFinite(digits) ? digits : 3)),
  );

  return (
    <section
      className="terminal-analysis"
      aria-label={`${symbol} ${text('technical analysis')}`}
    >
      {/* Header */}

      <header className="ta-header">
        <h3>{text('Technical Analysis')}</h3>

        <span>
          {symbol} · {analysisTimeframe}
        </span>
      </header>

      {/* Timeframe selector */}

      <div
        className="ta-timeframes"
        role="group"
        aria-label={text('Analysis timeframe')}
      >
        <Tooltip
          content={text('Follow chart timeframe')}
          placement="bottom"
          offset={6}
          delay={180}
        >
          <Button
            type="button"
            variant="ghost"
            className="ta-timeframe ta-timeframe--auto"
            data-active={selectedTimeframe === null}
            aria-pressed={selectedTimeframe === null}
            onPress={() => setSelectedTimeframe(null)}
          >
            {text('Auto')}
          </Button>
        </Tooltip>

        <span
          className="ta-timeframe-separator"
          aria-hidden="true"
        />

        {ANALYSIS_TIMEFRAMES.map(({ label, value }) => {
          const active = selectedTimeframe === value;

          return (
            <Button
              key={value}
              type="button"
              variant="ghost"
              className="ta-timeframe"
              data-active={active}
              aria-pressed={active}
              onPress={() => setSelectedTimeframe(value)}
            >
              {label}
            </Button>
          );
        })}
      </div>

      {/* Analysis data */}

      <div
        className="ta-scroll"
        ref={scrollbar}
      >
        <div className="ta-content">
          {isReplaying ? (
            <PanelState
              icon={ChartNoAxesCombined}
              title={text('Analysis paused in replay')}
              description={text('Live candle data is not used during backtesting.')}
            />
          ) : useChartData ? (
            <AnalysisContent
              candles={candles}
              digits={precision}
              loading={loading}
              error={error}
            />
          ) : (
            <IndependentAnalysis
              symbol={symbol}
              timeframe={analysisTimeframe}
              digits={precision}
            />
          )}
        </div>
      </div>
    </section>
  );
});
