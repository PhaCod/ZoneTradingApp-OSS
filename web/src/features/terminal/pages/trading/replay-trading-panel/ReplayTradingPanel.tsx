import { BarChart3, Download, History, Inbox, Plus, Settings2, X } from 'lucide-react';
import { Tooltip } from '../../../../../shared/ui/index.ts';
import { useState, type ReactNode } from 'react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { cn } from '../../../lib/utils.ts';
import {
  replayEquity,
  replayPositionPnl,
  replayStats,
} from '../../../services/replayBroker.ts';
import {
  activeReplaySession,
  canEditReplaySession,
  synchronizedReplayAction,
  useReplayTradingStore,
  type BacktestSession,
  type submitReplayAction,
} from '../../../services/replayTradingStore.ts';
import { useTradingStore } from '../../../services/store/store.tsx';
import { PartialCloseControl } from '../partial-close-control/PartialCloseControl.tsx';
import { ReplayDropdown } from '../replay-dropdown/ReplayDropdown.tsx';
import { resetReplayTrading } from '../useReplayBroker.ts';
import { exportBacktestCsv } from './helpers.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import './replay-trading-panel.css';
import { TerminalText } from '../../../i18n/TerminalText.tsx';

const stamp = (time: number) =>
  new Date(time).toLocaleString(undefined, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
const number = (value: number) =>
  Number.isFinite(value)
    ? value.toLocaleString(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })
    : '∞';
const tone = (value: number) => (value >= 0 ? 'text-buy' : 'text-sell');
const button = 'replay-report__action';
const cell = 'replay-report__cell';

function ActionTooltip({ content, children }: { content: string; children: ReactNode }) {
  return (
    <Tooltip
      content={content}
      placement="top"
      delay={180}
      closeDelay={0}
      offset={6}
      wrapTrigger
      triggerClassName="replay-report__action-trigger"
    >
      {children}
    </Tooltip>
  );
}

function EmptyState({
  title,
  icon: Icon = Inbox,
}: {
  title: string;
  icon?: typeof Inbox;
}) {
  return (
    <div
      className="replay-report__empty"
      role="status"
    >
      <Icon
        size={20}
        strokeWidth={1.5}
        aria-hidden="true"
      />
      <span>{title}</span>
    </div>
  );
}

function EquityCurve({ session }: { session: BacktestSession }) {
  const text = useTerminalText();
  const points = [
    { time: session.startAt, equity: session.settings.startingBalance },
    ...session.book.equityCurve,
  ];
  const low = points.reduce((value, p) => Math.min(value, p.equity), Infinity);
  const high = points.reduce((value, p) => Math.max(value, p.equity), -Infinity);
  const width = 640;
  const height = 90;
  const padding = 8;
  const start = points.reduce((value, p) => Math.min(value, p.time), Infinity);
  const end = points.reduce((value, p) => Math.max(value, p.time), -Infinity);
  const path = points
    .map(
      (p, i) =>
        `${i ? 'L' : 'M'}${padding + ((p.time - start) / Math.max(1, end - start)) * (width - 2 * padding)},${height - padding - ((p.equity - low) / Math.max(1, high - low)) * (height - 2 * padding)}`,
    )
    .join(' ');

  return (
    <svg
      role="img"
      aria-label={text('Backtest equity curve')}
      viewBox={`0 0 ${width} ${height}`}
      className="replay-report__curve"
      preserveAspectRatio="none"
    >
      {[0.25, 0.5, 0.75].map((fraction) => (
        <line
          key={fraction}
          x1={padding}
          x2={width - padding}
          y1={height * fraction}
          y2={height * fraction}
          className="replay-report__curve-grid"
          vectorEffect="non-scaling-stroke"
        />
      ))}
      <path
        d={path}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

export type BacktestReport = 'positions' | 'orders' | 'history' | 'statistics';
const reportLabels: Record<BacktestReport, string> = {
  positions: 'Positions',
  orders: 'Orders',
  history: 'Trade history',
  statistics: 'Statistics',
};

export function ReplayTradingPanel({
  report,
  sessionId,
  onSessionChange,
  onViewHistory,
  toolbar,
}: {
  report: BacktestReport;
  sessionId?: string;
  onSessionChange?: (id: string) => void;
  onViewHistory?: (id: string) => void;
  toolbar?: ReactNode;
}) {
  const text = useTerminalText();
  const broker = useReplayTradingStore();
  const isReplaying = useTradingStore((s) => s.isReplaying);
  const [showSettings, setShowSettings] = useState(false);
  const [balance, setBalance] = useState(() =>
    String(activeReplaySession()?.settings.startingBalance ?? 10000),
  );
  const [commission, setCommission] = useState(() =>
    String(activeReplaySession()?.settings.commissionPerLotSide ?? 0),
  );
  const [error, setError] = useState<string | null>(null);
  const session =
    broker.sessions.find((s) => s.id === (sessionId || broker.activeId)) ??
    broker.sessions[0];
  if (!session) {
    return (
      <div className="terminal-replay-report">
        <EmptyState
          title={text('No backtest session yet')}
          icon={BarChart3}
        />
      </div>
    );
  }
  const active = session.id === broker.activeId && isReplaying;
  const ready = active && canEditReplaySession(session);
  const book = session.book;
  const stats = replayStats(book, session.settings);
  const act = async (
    symbolName: string,
    action: Parameters<typeof submitReplayAction>[1],
  ) => {
    try {
      await synchronizedReplayAction(symbolName, action);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to update order');
    }
  };

  return (
    <div
      aria-label={`${text('Replay')} ${text(reportLabels[report])}`}
      className="terminal-replay-report"
      data-report={report}
    >
      <div className="replay-report__summary">
        <div className="replay-report__metrics">
          <span className="replay-report__metric">
            {text('Balance')}{' '}
            <strong className="replay-report__metric-value">
              {number(book.balance)}
            </strong>
          </span>
          <span className="replay-report__metric">
            {text('Equity')}{' '}
            <strong className="replay-report__metric-value">
              {number(replayEquity(book))}
            </strong>
          </span>
          <span className="replay-report__metric">
            {text('Realized')}{' '}
            <strong className={cn('replay-report__metric-value', tone(stats.net))}>
              {number(stats.net)}
            </strong>
          </span>
          <span className="replay-report__metric">
            {text('Open P&L')}{' '}
            <strong className={cn('replay-report__metric-value', tone(stats.floating))}>
              {number(stats.floating)}
            </strong>
          </span>
        </div>
        <span className="replay-report__status">
          {session.settings.currency} ·{' '}
          {text(active ? 'Simulated · Historical spread' : 'Saved session')}
        </span>
        <div className="replay-report__toolbar">
          {toolbar}
          {report === 'statistics' && (
            <ReplayDropdown
              label={text('Backtest session')}
              value={session.id}
              options={broker.sessions.map((s) => ({
                value: s.id,
                label: `${stamp(s.startAt)}${s.id === broker.activeId ? ` · ${text('Active')}` : ''}`,
                caption: `${stamp(s.startAt)} · ${s.book.deals.length} ${text('closed')}`,
              }))}
              onChange={(id) => onSessionChange?.(id)}
            />
          )}
          {(report === 'history' || report === 'statistics') && (
            <ActionTooltip content={text('Export history CSV')}>
              <ControlButton
                type="button"
                aria-label={text('Export backtest CSV')}
                onClick={() => exportBacktestCsv(session)}
                className={cn(button, 'replay-report__action--icon')}
              >
                <Download
                  size={13}
                  strokeWidth={1.7}
                  aria-hidden="true"
                />
              </ControlButton>
            </ActionTooltip>
          )}
          {report === 'statistics' && (
            <ActionTooltip content={text('Backtest session settings')}>
              <ControlButton
                type="button"
                aria-label={text('Backtest session settings')}
                aria-expanded={showSettings}
                onClick={() => setShowSettings(!showSettings)}
                className={cn(button, 'replay-report__action--icon')}
              >
                <Settings2
                  size={13}
                  strokeWidth={1.7}
                  aria-hidden="true"
                />
              </ControlButton>
            </ActionTooltip>
          )}
          {active && report === 'positions' && !!book.positions.length && (
            <ControlButton
              type="button"
              disabled={!ready}
              className={cn(button, 'text-sell')}
              onClick={() => {
                for (const p of book.positions) {
                  act(p.symbol, { type: 'close', id: p.id });
                }
              }}
            >
              {text('Close all')}
            </ControlButton>
          )}
          {active && report === 'orders' && !!book.orders.length && (
            <ControlButton
              type="button"
              disabled={!ready}
              className={button}
              onClick={() => {
                for (const order of book.orders) {
                  act(order.symbol, { type: 'cancel', id: order.id });
                }
              }}
            >
              {text('Cancel all')}
            </ControlButton>
          )}
        </div>
      </div>
      {showSettings && (
        <form
          className="replay-report__settings"
          onSubmit={(event) => {
            event.preventDefault();
            try {
              resetReplayTrading({
                startingBalance: Number(balance),
                currency:
                  activeReplaySession()?.settings.currency ?? session.settings.currency,
                commissionPerLotSide: Number(commission),
              });
              onSessionChange?.(activeReplaySession()!.id);
              setShowSettings(false);
              setError(null);
            } catch (e) {
              setError(e instanceof Error ? e.message : 'Unable to start session');
            }
          }}
        >
          <label className="replay-report__field">
            {text('Starting balance')}
            <ControlInput
              aria-label={text('Backtest starting balance')}
              type="number"
              min="1"
              value={balance}
              onChange={(e) => setBalance(e.target.value)}
              className="replay-report__input"
            />
          </label>
          <label className="replay-report__field">
            {text('Commission / lot / side')} ({session.settings.currency})
            <ControlInput
              aria-label={text('Backtest commission')}
              type="number"
              min="0"
              step="0.01"
              value={commission}
              onChange={(e) => setCommission(e.target.value)}
              className="replay-report__input"
            />
          </label>
          <ControlButton
            type="submit"
            disabled={!isReplaying || broker.loading}
            className={cn(button, 'replay-report__new-session')}
          >
            <Plus className="h-3 w-3" />
            {text('New session here')}
          </ControlButton>
          <span className="replay-report__settings-note">
            {text(
              'Current session is saved. Spread comes from MT5 ticks; commission defaults to 0. Swap is not charged.',
            )}
          </span>
        </form>
      )}
      {(error || (active && broker.error)) && (
        <div
          role="alert"
          className="replay-report__error text-destructive"
        >
          {text(error ?? broker.error ?? '')}
          {broker.error && (
            <ControlButton
              type="button"
              onClick={() =>
                useReplayTradingStore.setState((s) => ({ retry: s.retry + 1 }))
              }
              className="underline"
            >
              {text('Retry')}
            </ControlButton>
          )}
        </div>
      )}
      <div
        aria-label={`${text('Backtest')} ${text(reportLabels[report])} ${text('report')}`}
        className={cn(
          'replay-report__body',
          report === 'statistics' && 'replay-report__body--statistics',
        )}
      >
        {report === 'statistics' && (
          <div className="replay-report__sessions">
            <div className="replay-report__section-heading">
              <span>
                {broker.sessions.length} {text('backtest sessions')} ·{' '}
                {text('Select a session to inspect its results')}
              </span>
              <span>
                {broker.sessions.reduce((sum, s) => sum + s.book.deals.length, 0)}{' '}
                {text('closed trades')}
              </span>
            </div>
            <div className="replay-report__sessions-table">
              <table
                aria-label={text('Backtest sessions')}
                className="replay-report__table replay-report__table--sessions"
              >
                <thead className="replay-report__thead">
                  <tr>
                    {[
                      'Session start',
                      'Symbols',
                      'Trades',
                      'Net P&L',
                      'Win rate',
                      'Max drawdown',
                      'Status',
                      '',
                    ].map((h, i) => (
                      <th
                        scope="col"
                        key={i}
                        className={cell}
                      >
                        {text(h)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {broker.sessions.map((item) => {
                    const summary = replayStats(item.book, item.settings);
                    const names =
                      [...new Set(item.commands.map((c) => c.quote.symbol))].join(', ') ||
                      '—';

                    return (
                      <tr
                        key={item.id}
                        className={cn(
                          'replay-report__row',
                          item.id === session.id && 'replay-report__row--selected',
                        )}
                      >
                        <td className={cell}>
                          <ControlButton
                            type="button"
                            onClick={() => onSessionChange?.(item.id)}
                            aria-label={`${text('View backtest')} ${item.id}`}
                            className="replay-report__session-link"
                          >
                            {stamp(item.startAt)}
                          </ControlButton>
                        </td>
                        <td className={cell}>{names}</td>
                        <td className={cell}>{summary.trades}</td>
                        <td className={cn(cell, tone(summary.net))}>
                          {number(summary.net)} {item.settings.currency}
                        </td>
                        <td className={cell}>{number(summary.winRate)}%</td>
                        <td className={cell}>{number(item.book.maxDrawdownPercent)}%</td>
                        <td className={cell}>
                          {text(item.id === broker.activeId ? 'Active' : 'Saved')}
                        </td>
                        <td className="px-2">
                          <ControlButton
                            type="button"
                            className={button}
                            onClick={() => onViewHistory?.(item.id)}
                          >
                            {text('Trade history')}
                          </ControlButton>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
        {report === 'positions' && (
          <div
            className="replay-report__table-area"
            data-empty={!book.positions.length}
          >
            <div className="replay-report__table-scroll">
              <table className="replay-report__table replay-report__table--positions">
                <thead className="replay-report__thead">
                  <tr>
                    {[
                      'Symbol',
                      'Side / Lots',
                      'Entry',
                      'Current',
                      'SL',
                      'TP',
                      'Open P&L',
                      'Actions',
                    ].map((h) => (
                      <th
                        scope="col"
                        key={h}
                        className={cell}
                      >
                        {text(h)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {book.positions.map((p) => (
                    <tr
                      key={p.id}
                      className="replay-report__row"
                    >
                      <td className={cell}>{p.symbol}</td>
                      <td
                        className={cn(cell, p.side === 'BUY' ? 'text-buy' : 'text-sell')}
                      >
                        {p.side} {p.quantity}
                      </td>
                      <td className={cell}>{p.entryPrice}</td>
                      <td className={cell}>
                        {p.side === 'BUY'
                          ? book.quotes[p.symbol]?.bid
                          : book.quotes[p.symbol]?.ask}
                      </td>
                      <td className={cell}>{p.stopLoss ?? '—'}</td>
                      <td className={cell}>{p.takeProfit ?? '—'}</td>
                      <td
                        className={cn(
                          cell,
                          tone(replayPositionPnl(p, book.quotes[p.symbol])),
                        )}
                      >
                        {number(replayPositionPnl(p, book.quotes[p.symbol]))}
                      </td>
                      <td className="replay-report__actions-cell">
                        <div className="replay-report__actions">
                          <PartialCloseControl
                            label={`${text('Partial close replay')} ${p.id}`}
                            quantity={p.quantity}
                            instrument={p.instrument}
                            disabled={!ready}
                            onClose={(quantity) =>
                              synchronizedReplayAction(p.symbol, {
                                type: 'close',
                                id: p.id,
                                quantity,
                              })
                            }
                          />
                          <ActionTooltip content={text('Move stop loss to entry (BE)')}>
                            <ControlButton
                              type="button"
                              disabled={!ready}
                              aria-label={`${text('Breakeven')} ${p.id}`}
                              className={cn(button, 'replay-report__action--icon')}
                              onClick={() =>
                                act(p.symbol, {
                                  type: 'modify',
                                  id: p.id,
                                  changes: { stopLoss: p.entryPrice },
                                })
                              }
                            >
                              <TerminalText label={'BE'} />
                            </ControlButton>
                          </ActionTooltip>
                          <ActionTooltip content={text('Close half of position')}>
                            <ControlButton
                              type="button"
                              disabled={
                                !ready ||
                                p.quantity / 2 < p.instrument.minLot ||
                                Math.abs(
                                  p.quantity / 2 / p.instrument.lotStep -
                                    Math.round(p.quantity / 2 / p.instrument.lotStep),
                                ) > 1e-6
                              }
                              className={cn(button, 'replay-report__action--icon')}
                              aria-label={`${text('Close half')} ${p.id}`}
                              onClick={() =>
                                act(p.symbol, {
                                  type: 'close',
                                  id: p.id,
                                  quantity: p.quantity / 2,
                                })
                              }
                            >
                              ½
                            </ControlButton>
                          </ActionTooltip>
                          <ActionTooltip content={text('Close position')}>
                            <ControlButton
                              type="button"
                              disabled={!ready}
                              className={cn(
                                button,
                                'replay-report__action--icon replay-report__action--danger text-sell',
                              )}
                              aria-label={`${text('Close replay position')} ${p.id}`}
                              onClick={() => act(p.symbol, { type: 'close', id: p.id })}
                            >
                              <X
                                size={13}
                                strokeWidth={1.7}
                                aria-hidden="true"
                              />
                            </ControlButton>
                          </ActionTooltip>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!book.positions.length && <EmptyState title={text('No open positions.')} />}
          </div>
        )}
        {report === 'orders' && (
          <div
            className="replay-report__table-area"
            data-empty={!book.orders.length}
          >
            <div className="replay-report__table-scroll">
              <table className="replay-report__table replay-report__table--orders">
                <thead className="replay-report__thead">
                  <tr>
                    {[
                      'Symbol',
                      'Type',
                      'Lots',
                      'Entry',
                      'SL',
                      'TP',
                      'Placed',
                      'Actions',
                    ].map((h, i) => (
                      <th
                        scope="col"
                        key={i}
                        className={cell}
                      >
                        {text(h)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {book.orders.map((o) => (
                    <tr
                      key={o.id}
                      className="replay-report__row"
                    >
                      <td className={cell}>{o.symbol}</td>
                      <td className={cell}>
                        <span className={o.side === 'BUY' ? 'text-buy' : 'text-sell'}>
                          {o.side}
                        </span>{' '}
                        <span className="replay-report__muted">{o.kind}</span>
                      </td>
                      <td className={cell}>{o.quantity}</td>
                      <td className={cell}>{o.price}</td>
                      <td className={cell}>{o.stopLoss ?? '—'}</td>
                      <td className={cell}>{o.takeProfit ?? '—'}</td>
                      <td className={cell}>{stamp(o.createdAt)}</td>
                      <td className="replay-report__actions-cell">
                        <ActionTooltip content={text('Cancel order')}>
                          <ControlButton
                            type="button"
                            disabled={!ready}
                            className={cn(
                              button,
                              'replay-report__action--icon replay-report__action--danger text-sell',
                            )}
                            aria-label={`${text('Cancel replay order')} ${o.id}`}
                            onClick={() => act(o.symbol, { type: 'cancel', id: o.id })}
                          >
                            <X
                              size={13}
                              strokeWidth={1.7}
                              aria-hidden="true"
                            />
                          </ControlButton>
                        </ActionTooltip>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!book.orders.length && <EmptyState title={text('No pending orders.')} />}
          </div>
        )}
        {report === 'history' && (
          <div
            className="replay-report__table-area"
            data-empty={!book.deals.length}
          >
            <div className="replay-report__table-scroll">
              <table className="replay-report__table replay-report__table--history">
                <thead className="replay-report__thead">
                  <tr>
                    {[
                      'Symbol',
                      'Side',
                      'Lots',
                      'Opened',
                      'Closed',
                      'Entry → Exit',
                      'Spread in / out',
                      'Fees',
                      'Net P&L',
                      'Exit',
                    ].map((h) => (
                      <th
                        scope="col"
                        key={h}
                        className={cell}
                      >
                        {text(h)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {[...book.deals].reverse().map((d) => (
                    <tr
                      key={d.dealId}
                      className="replay-report__row"
                    >
                      <td className={cell}>{d.symbol}</td>
                      <td
                        className={cn(cell, d.side === 'BUY' ? 'text-buy' : 'text-sell')}
                      >
                        {d.side}
                      </td>
                      <td className={cell}>{d.quantity}</td>
                      <td className={cell}>{stamp(d.openedAt)}</td>
                      <td className={cell}>{stamp(d.closedAt)}</td>
                      <td className={cell}>
                        {d.entryPrice} → {d.exitPrice}
                      </td>
                      <td className={cell}>
                        {Number((d.entryAsk - d.entryBid).toPrecision(6))} /{' '}
                        {Number((d.exitAsk - d.exitBid).toPrecision(6))}
                      </td>
                      <td className={cell}>{number(d.fees)}</td>
                      <td className={cn(cell, tone(d.netPnl))}>{number(d.netPnl)}</td>
                      <td className={cell}>{d.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!book.deals.length && <EmptyState title={text('No closed trades.')} />}
          </div>
        )}
        {report === 'statistics' && (
          <div className="replay-report__statistics">
            <div className="replay-report__stats-grid">
              {(
                [
                  ['Net P&L', `${number(stats.net)} ${session.settings.currency}`],
                  ['Win rate', `${number(stats.winRate)}%`],
                  ['Profit factor', number(stats.profitFactor)],
                  [
                    'Max drawdown',
                    `${number(book.maxDrawdown)} (${number(book.maxDrawdownPercent)}%)`,
                  ],
                  ['Expectancy / exit', number(stats.expectancy)],
                  [
                    'Closed / wins / losses',
                    `${stats.trades} / ${stats.wins} / ${stats.losses}`,
                  ],
                  ['Equity return', `${number(stats.returnPercent)}%`],
                  ['Commission paid', number(stats.fees)],
                  ['Initial balance', number(session.settings.startingBalance)],
                ] as const
              ).map(([label, value]) => (
                <div
                  key={label}
                  className="replay-report__stat"
                >
                  <p>{text(label)}</p>
                  <strong
                    className={
                      label === 'Net P&L'
                        ? tone(stats.net)
                        : label === 'Equity return'
                          ? tone(stats.returnPercent)
                          : undefined
                    }
                  >
                    {value}
                  </strong>
                </div>
              ))}
            </div>
            <section className="replay-report__chart">
              <div className="replay-report__chart-heading">
                <span>
                  {text('Equity')} · {session.settings.currency}
                </span>
                <strong>{number(replayEquity(book))}</strong>
              </div>
              <EquityCurve session={session} />
            </section>
          </div>
        )}
        {(report === 'statistics' || report === 'orders') && (
          <details className="replay-report__activity">
            <summary className="replay-report__activity-toggle">
              <History className="h-3 w-3" />
              {text('Order activity')} · {book.log.length}
            </summary>
            <ol className="replay-report__activity-list">
              {[...book.log].reverse().map((event, i) => (
                <li
                  key={i}
                  className="replay-report__activity-item"
                >
                  <time className="replay-report__activity-time">
                    {stamp(event.time)}
                  </time>
                  <span>{text(event.message)}</span>
                </li>
              ))}
              {!book.log.length && (
                <li className="replay-report__activity-empty">
                  {text('No order activity.')}
                </li>
              )}
            </ol>
          </details>
        )}
      </div>
      {report === 'statistics' && (
        <div className="replay-report__footer">
          {text('Saved in this browser')} · {stamp(session.startAt)} →{' '}
          {stamp(session.cursor)}
        </div>
      )}
    </div>
  );
}
