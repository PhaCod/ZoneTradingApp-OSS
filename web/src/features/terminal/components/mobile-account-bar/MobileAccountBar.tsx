import { cn } from '../../lib/utils.ts';
import { useLiveTradingStore } from '../../services/liveTrading.ts';
import { replayEquity } from '../../services/replayBroker.ts';
import { useReplayTradingStore } from '../../services/replayTradingStore.ts';
import { useTradingStore } from '../../services/store/store.tsx';
import { TerminalText } from '../../i18n/TerminalText.tsx';

/**
 * Mobile-optimized account summary strip shown at top of trading page.
 */
export function MobileAccountBar({
  balance,
  equity,
  margin,
  pnl,
}: {
  balance: number;
  equity: number;
  margin: number;
  pnl: number;
}) {
  const replay = useTradingStore((s) => s.isReplaying);
  const live = useLiveTradingStore((s) => (replay ? null : s.account));
  const session = useReplayTradingStore((s) =>
    replay ? s.sessions.find((session) => session.id === s.activeId) : undefined,
  );
  const currency = session?.settings.currency ?? live?.currency ?? 'USD';
  const unit = currency === 'USD' ? '$' : `${currency} `;
  if (session) {
    balance = session.book.balance;
    equity = replayEquity(session.book);
    margin = 0;
    pnl = equity - balance;
  } else if (live) {
    balance = live.balance;
    equity = live.equity;
    margin = live.margin;
    pnl = equity - balance;
  }

  const whole = (value: number) =>
    `${unit}${value.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
  const metrics = [
    { label: 'Bal', value: whole(balance), tone: '' },
    { label: 'Eq', value: whole(equity), tone: '' },
    {
      label: 'P&L',
      value: `${pnl >= 0 ? '+' : '-'}${unit}${Math.abs(pnl).toFixed(2)}`,
      tone: pnl >= 0 ? 'text-buy' : 'text-sell',
    },
    { label: 'Mgn', value: whole(margin), tone: '' },
  ];

  // One compact, horizontally scrollable line. Least important metrics sit last.
  return (
    <div
      className="mobile-account-bar md:hidden flex h-6 shrink-0 items-center gap-2 overflow-x-auto whitespace-nowrap border-b border-border bg-card px-2 no-scrollbar"
      data-testid="mobile-account-bar"
    >
      {metrics.map((metric, index) => (
        <span
          key={metric.label}
          className="inline-flex shrink-0 items-baseline gap-1"
        >
          {index > 0 && (
            <span
              aria-hidden="true"
              className="mr-1 h-3 w-px self-center bg-border"
            />
          )}
          <span className="text-[9px] uppercase text-muted-foreground">
            <TerminalText label={metric.label} />
          </span>
          <span
            className={cn(
              'font-mono text-[11px] font-bold tabular-nums',
              metric.tone || 'text-foreground',
            )}
          >
            {metric.value}
          </span>
        </span>
      ))}
    </div>
  );
}
