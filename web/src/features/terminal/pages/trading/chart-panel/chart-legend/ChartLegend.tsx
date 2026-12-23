import type { Ref as ReactRef } from 'react';
import { Tooltip } from '../../../../../../shared/ui/tooltip/Tooltip.tsx';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';
import { cn } from '../../../../lib/utils.ts';
import type { Timeframe } from '../../constants.ts';
import type { OhlcvLegend, TickData } from './legend.ts';

// ── HUD presentational sub-components ────────────────────────────────────────
// Extracted so the legend's per-value colour ternaries live here instead of
// inflating the ChartPanel render function's cognitive complexity.

function OhlcvCell({
  label,
  value,
  digits,
  up,
  bold,
}: {
  label: string;
  value: number;
  digits: number;
  up: boolean;
  bold?: boolean;
}) {
  return (
    <>
      <span className="text-muted-foreground/70">{label}</span>
      <span
        className={cn(
          up ? 'text-success' : 'text-[#f6465d]',
          bold ? 'font-semibold' : 'font-medium',
        )}
      >
        {value.toFixed(digits)}
      </span>
    </>
  );
}

function OhlcvLegendRow({
  legend,
  pipDigits,
  showVolume,
  priceOffset,
}: {
  legend: OhlcvLegend;
  pipDigits: number;
  showVolume: boolean;
  priceOffset: number;
}) {
  const up = legend.c >= legend.o;
  const open = legend.o + priceOffset;
  const change =
    priceOffset === 0
      ? legend.change
      : open === 0
        ? 0
        : ((legend.c - legend.o) / open) * 100;

  return (
    <>
      <OhlcvCell
        label="O"
        value={legend.o + priceOffset}
        digits={pipDigits}
        up={up}
      />
      <OhlcvCell
        label="H"
        value={legend.h + priceOffset}
        digits={pipDigits}
        up={up}
      />
      <OhlcvCell
        label="L"
        value={legend.l + priceOffset}
        digits={pipDigits}
        up={up}
      />
      <span
        className={cn('font-semibold', change >= 0 ? 'text-success' : 'text-[#f6465d]')}
      >
        {change >= 0 ? '+' : ''}
        {change.toFixed(2)}%
      </span>
      {showVolume && legend.v > 0 && (
        <>
          <span className="text-muted-foreground/70">V</span>
          <span className="text-foreground/60">{legend.v.toLocaleString()}</span>
        </>
      )}
    </>
  );
}

function BidAskRow({
  tick,
  pipDigits,
  priceOffset,
}: {
  tick: TickData;
  pipDigits: number;
  priceOffset: number;
}) {
  const translate = useTerminalText();
  const spread = ((tick.ask - tick.bid) * 10 ** pipDigits).toFixed(1);

  return (
    <div className="flex items-center gap-2 text-[10px] font-mono">
      <span className="text-muted-foreground/50">{translate('Bid')}</span>
      <span className="text-success/80">
        {(tick.bid + priceOffset).toFixed(pipDigits)}
      </span>
      <span className="text-muted-foreground/50">{translate('Ask')}</span>
      <span className="text-[#f6465d]/80">
        {(tick.ask + priceOffset).toFixed(pipDigits)}
      </span>
      <span className="text-muted-foreground/50">{translate('Spread')}</span>
      <span className="text-foreground/50">{spread}</span>
    </div>
  );
}

export function CurrentPriceBadge({
  price,
  countdown,
  top,
  right,
  backgroundColor,
  textColor,
  digits,
  fontSize,
  width,
  marginRight,
  gap,
  paddingLeft,
  paddingRight,
  paddingY,
  countdownFontSize,
  countdownPaddingTop,
  countdownColor,
  countdownColorIsCustom,
  countdownPosition,
  badgeRef,
}: {
  price: number;
  countdown: string;
  top: number;
  right: number;
  backgroundColor: string;
  textColor: string;
  digits: number;
  fontSize: number;
  width: number;
  marginRight: number;
  gap: number;
  paddingLeft: number;
  paddingRight: number;
  paddingY: number;
  countdownFontSize: number;
  countdownPaddingTop: number;
  countdownColor: string;
  countdownColorIsCustom: boolean;
  countdownPosition: 'right' | 'left' | 'top' | 'bottom';
  badgeRef: ReactRef<HTMLDivElement | null>;
}) {
  return (
    <div
      ref={badgeRef}
      className="absolute z-10 -translate-y-1/2 overflow-hidden rounded-sm text-center font-mono leading-none pointer-events-none select-none"
      style={{
        top: Math.max(0, top),
        right: right + marginRight,
        // Saved width is a minimum: longer prices/countdowns need their full text.
        minWidth: width,
        width: 'max-content',
        backgroundColor,
        color: textColor,
      }}
    >
      <div
        className={cn(
          'flex items-center justify-center font-semibold',
          countdownPosition === 'top' || countdownPosition === 'bottom'
            ? 'flex-col'
            : 'flex-row',
        )}
        style={{
          gap,
          paddingInlineStart: paddingLeft,
          paddingInlineEnd: paddingRight,
          paddingBlock: paddingY,
        }}
      >
        <span
          className={cn(
            'shrink-0 whitespace-nowrap',
            countdownPosition === 'left' && 'order-2',
          )}
          style={{ fontSize, lineHeight: 'normal' }}
        >
          {price.toFixed(digits)}
        </span>
        {countdown && (
          <span
            className={cn(
              'inline-flex shrink-0 items-center justify-center whitespace-nowrap font-medium',
              !countdownColorIsCustom && 'opacity-80',
              countdownPosition === 'left' && 'order-1',
            )}
            style={{
              minHeight: fontSize,
              fontSize: countdownFontSize,
              lineHeight: 'normal',
              paddingTop: countdownPaddingTop,
              color: countdownColor,
            }}
          >
            {countdown}
          </span>
        )}
      </div>
    </div>
  );
}

// Symbol / timeframe / OHLCV header in the chart's top-left corner.
// Extracted so the visibility branching doesn't inflate ChartPanel's CC.
export function ChartLegendHeader({
  selectedSymbol,
  priceOffset,
  timeframe,
  legend,
  tick,
  pipDigits,
  showOhlcLegend,
  showVolume,
  showSymbolTimeframe,
  showBidAskSpread,
  toolbarStick,
  toolbarDock,
}: {
  selectedSymbol: string;
  priceOffset: number;
  timeframe: Timeframe;
  legend: OhlcvLegend | null;
  tick?: TickData;
  pipDigits: number;
  showOhlcLegend: boolean;
  showVolume: boolean;
  showSymbolTimeframe: boolean;
  showBidAskSpread: boolean;
  toolbarStick: boolean;
  toolbarDock: 'left' | 'right' | 'top' | 'bottom';
}) {
  const translate = useTerminalText();
  const positionClass =
    toolbarStick && toolbarDock === 'left'
      ? 'left-12 top-2'
      : toolbarStick && toolbarDock === 'top'
        ? 'left-3 top-10'
        : 'left-3 top-2';

  return (
    <div className={`absolute ${positionClass} z-10 pointer-events-none select-none`}>
      {(showSymbolTimeframe || (legend && showOhlcLegend)) && (
        <div className="flex items-center gap-2 text-[11px] font-mono leading-none mb-1">
          {showSymbolTimeframe && (
            <>
              <span className="text-foreground font-bold text-[13px] tracking-tight">
                {selectedSymbol}
              </span>
              <span className="text-muted-foreground font-medium">{timeframe}</span>
              {priceOffset !== 0 && (
                <Tooltip
                  content={translate(
                    'Chart and order inputs include this offset. Orders convert to broker prices automatically.',
                  )}
                  inline
                >
                  <span className="shrink-0 whitespace-nowrap rounded border border-border px-1 py-0.5 text-[9px] text-muted-foreground">
                    {translate('Offset')} {priceOffset > 0 ? '+' : ''}
                    {priceOffset}
                  </span>
                </Tooltip>
              )}
            </>
          )}
          {legend && showOhlcLegend && (
            <OhlcvLegendRow
              legend={legend}
              pipDigits={pipDigits}
              showVolume={showVolume}
              priceOffset={priceOffset}
            />
          )}
        </div>
      )}
      {/* Secondary info row: Bid / Ask / Spread */}
      {tick && showBidAskSpread && (
        <BidAskRow
          tick={tick}
          pipDigits={pipDigits}
          priceOffset={priceOffset}
        />
      )}
    </div>
  );
}
