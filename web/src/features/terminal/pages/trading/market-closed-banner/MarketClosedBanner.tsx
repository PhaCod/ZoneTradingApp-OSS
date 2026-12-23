import { Clock, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { terminalStorage } from '../../../integration/storage.ts';
import { cn } from '../../../lib/utils.ts';
import type { Symbol } from '../../../services/schemas.ts';
import { useTradingStore } from '../../../services/store/store.tsx';
import type { ChartLayout } from '../chartLayouts.ts';
import { isForexDefaultOpen, isInWindow, type TradingHours } from '../marketSession.ts';
import { TerminalText } from '../../../i18n/TerminalText.tsx';

/**
 * How long after the last tick we consider the feed still live.
 * 3 minutes covers the ~5-minute XAUUSD/forex daily rollover gap and brief
 * feed interruptions without masking genuine weekend/holiday closures.
 */
const LIVE_TICK_GRACE_MS = 3 * 60_000;

/**
 * On initial mount the tick store is empty. Wait this long before falling
 * back to schedule-based logic so the first ticks have a chance to arrive.
 */
const STARTUP_HOLDOFF_MS = 10_000;
const DISMISSAL_KEY = 'market-closed-dismissal';
const EMPTY_HOURS: TradingHours[] = [];

function weekKey(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const part = (type: string) => Number(parts.find((item) => item.type === type)?.value);
  const day = new Date(Date.UTC(part('year'), part('month') - 1, part('day')));
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));

  return day.toISOString().slice(0, 10);
}

function readDismissal(): string | null {
  try {
    return terminalStorage.getItem(DISMISSAL_KEY);
  } catch {
    return null;
  }
}

function saveDismissal(value: string | null) {
  try {
    if (value) {
      terminalStorage.setItem(DISMISSAL_KEY, value);
    } else {
      terminalStorage.removeItem(DISMISSAL_KEY);
    }
  } catch {
    /* Keep dismissal functional when browser storage is unavailable. */
  }
}

function msUntilNextOpen(
  windows: TradingHours[],
  tz: string,
  category: string,
  now: Date,
): number | null {
  if (category?.toUpperCase() === 'CRYPTO') {
    return null;
  }

  // Scan minute-by-minute up to 7 days ahead
  for (let m = 1; m <= 10080; m++) {
    const candidate = new Date(now.getTime() + m * 60_000);
    const open =
      windows.length > 0
        ? isInWindow(windows, tz, candidate)
        : isForexDefaultOpen(candidate);
    if (open) {
      return m * 60_000;
    }
  }

  return null;
}

function formatCountdown(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const parts: string[] = [];
  if (days > 0) {
    parts.push(`${days}d`);
  }
  if (hours > 0 || days > 0) {
    parts.push(`${hours}h`);
  }
  if (days === 0) {
    parts.push(`${minutes}m ${seconds.toString().padStart(2, '0')}s`);
  }

  return parts.join(' ');
}

interface Props {
  symbolInfo: Symbol | undefined;
  chartLayout: ChartLayout;
}

export function MarketClosedBanner({ symbolInfo, chartLayout }: Props) {
  const [now, setNow] = useState(() => new Date());
  const [mountedAt] = useState(() => Date.now());
  const [dismissed, setDismissed] = useState(readDismissal);
  const ticks = useTradingStore((s) => s.ticks);
  const name = symbolInfo?.name;
  const category = symbolInfo?.category ?? '';
  const tradingHours = ((symbolInfo as Record<string, unknown> | undefined)
    ?.tradingHours ?? EMPTY_HOURS) as TradingHours[];
  const tz =
    ((symbolInfo as Record<string, unknown> | undefined)?.sessionTimezone as
      string | undefined) ?? 'UTC';
  const minute = Math.floor(now.getTime() / 60_000);
  const currentWeek = useMemo(() => weekKey(new Date(minute * 60_000), tz), [minute, tz]);
  const context = `${name ?? ''}:${currentWeek}`;
  const symbolTick = ticks[name ?? ''];
  const feedOpen =
    symbolTick && now.getTime() - symbolTick.timestamp < LIVE_TICK_GRACE_MS;
  const isOpen = useMemo(
    () =>
      tradingHours.length > 0
        ? isInWindow(tradingHours, tz, new Date(minute * 60_000))
        : isForexDefaultOpen(new Date(minute * 60_000)),
    [tradingHours, tz, minute],
  );
  const visible =
    !!symbolInfo &&
    category.toUpperCase() !== 'CRYPTO' &&
    !feedOpen &&
    (!!symbolTick || now.getTime() - mountedAt >= STARTUP_HOLDOFF_MS) &&
    !isOpen &&
    dismissed !== context;
  const nextOpen = useMemo(() => {
    if (!visible) {
      return null;
    }
    const duration = msUntilNextOpen(
      tradingHours,
      tz,
      category,
      new Date(minute * 60_000),
    );

    return duration == null ? null : minute * 60_000 + duration;
  }, [visible, tradingHours, tz, category, minute]);

  useEffect(() => {
    // Changing symbol (including through an open market) or week starts a new
    // notification context. A normal rerender/remount keeps the dismissal.
    if (name && dismissed && dismissed !== context) {
      setDismissed(null);
      saveDismissal(null);
    }
  }, [name, context, dismissed]);

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);

    return () => clearInterval(id);
  }, []);

  if (!visible) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        'relative flex items-center justify-center gap-2 px-9 py-1.5 bg-card text-red-500 dark:text-red-400 text-xs font-medium border-border',
        chartLayout !== '1' ? 'border-t' : 'border-b',
      )}
    >
      <Clock className="h-3 w-3 shrink-0" />
      <span>
        <TerminalText label={'Market closed'} />
        {nextOpen != null && (
          <>
            {' '}
            <TerminalText label={'· Opens in'} />{' '}
            <span className="font-mono tabular-nums">
              {formatCountdown(Math.max(0, nextOpen - now.getTime()))}
            </span>
          </>
        )}
      </span>
      <ControlButton
        type="button"
        aria-label="Dismiss market closed notice"
        title="Dismiss market closed notice"
        onClick={() => {
          setDismissed(context);
          saveDismissal(context);
        }}
        className="absolute right-1 top-1/2 flex h-6 min-h-0 w-6 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground hover:bg-secondary hover:text-foreground"
      >
        <X className="h-3 w-3" />
      </ControlButton>
    </div>
  );
}
