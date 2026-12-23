import {
  BarChart3,
  BookOpen,
  Bot,
  ChevronUp,
  Clock,
  History,
  Newspaper,
  TrendingUp,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { Switch, Tooltip } from '../../../../../shared/ui/index.ts';
import { TradeJournalPanel } from '../../../components/trading-dialogs/TradingDialogs.tsx';
import { computeLivePnl, computeLivePrice } from '../../../lib/livePnl.ts';
import {
  cn,
  formatCurrency,
  formatDate,
  formatNumber,
  pnlClass,
} from '../../../lib/utils.ts';
import type {
  CreateJournalEntryInput,
  JournalEntry,
  UpdateJournalEntryInput,
} from '../../../services/api/journal.ts';
import { useLiveTradingStore } from '../../../services/liveTrading.ts';
import {
  useCancelOrder,
  useCloseAllPositions,
  useClosedPositions,
  useClosePosition,
} from '../../../services/queries.ts';
import type { ReplayTimeline } from '../../../services/replay.ts';
import { useReplayTradingStore } from '../../../services/replayTradingStore.ts';
import type {
  Account,
  Candle,
  ClosedPosition,
  Order,
  Position,
} from '../../../services/schemas.ts';
import { useAuthStore, useTradingStore } from '../../../services/store/store.tsx';
import { toast } from '../../../services/toast.ts';
import { AiTraderPanel } from '../../ai-trader-page/AiTraderPage.tsx';
import { useI18n } from '../../../../../shared/i18n/useI18n.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import type { Timeframe } from '../constants.ts';
import { ForexFactoryNewsPanel } from '../forex-factory-news-panel/ForexFactoryNewsPanel.tsx';
import { LiveTradingPanel } from '../live-trading-panel/LiveTradingPanel.tsx';
import { OrdersTable } from '../orders-table/OrdersTable.tsx';
import { PositionsTable } from '../positions-table/PositionsTable.tsx';
import { ReplayControls } from '../replay-controls/ReplayControls.tsx';
import { ReplayDropdown } from '../replay-dropdown/ReplayDropdown.tsx';
import { ReplayTradingPanel } from '../replay-trading-panel/ReplayTradingPanel.tsx';
import {
  setTradeHistoryMarkers,
  useTradeHistoryMarkers,
} from '../trade-history-markers/store.ts';
import './bottom-panel.css';
import { TerminalText } from '../../../i18n/TerminalText.tsx';

const noTicks: ReturnType<typeof useTradingStore.getState>['ticks'] = {};

type TradingActionError = {
  error?: { message?: string };
  message?: string;
};

type AccountOption = Pick<Account, 'id'> & { label?: string | null };

function getErrorMessage(error: unknown): string {
  const actionError = error as TradingActionError;

  return actionError.error?.message || actionError.message || 'Request failed';
}

export interface BottomPanelProps {
  expanded?: boolean;
  onToggle?: () => void;
  tab:
    | 'positions'
    | 'orders'
    | 'history'
    | 'journal'
    | 'news'
    | 'ai-trader'
    | 'replay'
    | 'statistics';
  onTabChange: (
    t:
      | 'positions'
      | 'orders'
      | 'history'
      | 'journal'
      | 'news'
      | 'ai-trader'
      | 'replay'
      | 'statistics',
  ) => void;
  positions: Position[];
  orders: Order[];
  accountId: string | null;
  onModifyPosition?: (position: Position) => void;
  onModifyOrder?: (order: Order) => void;
  onSelectPositionSymbol?: (symbolName: string) => void;
  onSelectOrderSymbol?: (symbolName: string) => void;
  journalEntries: JournalEntry[];
  journalLoading: boolean;
  onCreateJournal: (data: CreateJournalEntryInput) => void;
  onUpdateJournal: (id: string, data: UpdateJournalEntryInput) => void;
  onDeleteJournal: (id: string) => void;
  aiTraderEnabled?: boolean;
  height?: number;
  isFeedConnected?: boolean;
  replayCandles?: Candle[];
  replayTimeframe?: Timeframe;
  replayPickerActive?: boolean;
  onToggleReplayPicker?: () => void;
  onExitReplay?: () => void;
  onReplayStep?: (direction: -1 | 1) => void;
  replayTimeline?: ReplayTimeline;
  onSelectReplayStart?: (timestamp: number) => Promise<void> | void;
  onStartReplay?: () => void;
  onRandomReplayStart?: (years: number) => Promise<void> | void;
  mt5Account?: {
    balance: number;
    equity: number;
    freeMargin: number;
    currency: string;
  } | null;
  mt5Positions?: Position[] | null;
  mt5History?: ClosedPosition[] | null;
  newsSymbol?: string;
}

export function BottomPanel({
  expanded = true,
  onToggle,
  tab,
  onTabChange,
  positions,
  orders,
  accountId,
  onModifyPosition,
  onModifyOrder,
  onSelectPositionSymbol,
  onSelectOrderSymbol,
  journalEntries,
  journalLoading,
  onCreateJournal,
  onUpdateJournal,
  onDeleteJournal,
  aiTraderEnabled,
  height = 220,
  isFeedConnected = true,
  mt5Account,
  mt5Positions,
  mt5History,
  newsSymbol,
  replayCandles = [],
  replayTimeframe = '1m',
  replayPickerActive = false,
  onToggleReplayPicker,
  onExitReplay,
  onReplayStep,
  replayTimeline,
  onStartReplay,
  onSelectReplayStart,
  onRandomReplayStart,
}: BottomPanelProps) {
  const { t } = useI18n();
  const text = useTerminalText();
  const isDemo = useAuthStore((s) => s.isDemo);
  const isReplaying = useTradingStore((s) => s.isReplaying);
  const replayBook = useReplayTradingStore(
    (s) => s.sessions.find((session) => session.id === s.activeId)?.book,
  );
  const sessions = useReplayTradingStore((s) => s.sessions);
  const activeReplayId = useReplayTradingStore((s) => s.activeId);
  const [historySessionId, setHistorySessionId] = useState('');
  const historyOnChart = useTradeHistoryMarkers();
  const [statisticsSessionId, setStatisticsSessionId] = useState('');
  const lastReplayId = useRef(activeReplayId);
  useEffect(() => {
    if (activeReplayId && activeReplayId !== lastReplayId.current) {
      setHistorySessionId('');
    }
    if (!isReplaying && lastReplayId.current) {
      setHistorySessionId('');
    }
    lastReplayId.current = activeReplayId;
  }, [activeReplayId, isReplaying]);
  const historySource = sessions.length ? (
    <ReplayDropdown
      label="Trade history source"
      value={
        historySessionId ||
        (isReplaying ? (activeReplayId ?? sessions[0]!.id) : 'account')
      }
      options={[
        ...(!isReplaying ? [{ value: 'account', label: 'Account history' }] : []),
        ...sessions.map((s) => ({
          value: s.id,
          label: `Backtest · ${new Date(s.startAt).toLocaleString()}${s.id === activeReplayId ? ' · Active' : ''}`,
        })),
      ]}
      onChange={(value) => setHistorySessionId(value === 'account' ? '' : value)}
    />
  ) : null;
  const cancelOrder = useCancelOrder();
  const closePosition = useClosePosition();
  const closeAllPositions = useCloseAllPositions();
  const accounts = useTradingStore((s) => s.accounts as AccountOption[]);
  const activeAccount = accounts.find((account) => account.id === accountId);

  const handleCancel = (orderId: string) => {
    if (!accountId || isDemo) {
      if (isDemo) {
        toast.warning(
          text('Demo Mode'),
          text('Trading actions are disabled in demo mode'),
        );
      }

      return;
    }
    if (!isFeedConnected) {
      toast.warning(
        text('No Data Feed'),
        text('Cannot cancel orders while disconnected'),
      );

      return;
    }
    if (cancelOrder.isPending) {
      return;
    }
    cancelOrder.mutate(
      { orderId, accountId },
      {
        onSuccess: () =>
          toast.info(text('Order Cancelled'), text('Pending order has been cancelled')),
        onError: (err: unknown) =>
          toast.error(text('Cancel Failed'), getErrorMessage(err)),
      },
    );
  };

  const handleClosePosition = (positionId: string) => {
    if (!accountId || isDemo) {
      if (isDemo) {
        toast.warning(
          text('Demo Mode'),
          text('Trading actions are disabled in demo mode'),
        );
      }

      return;
    }
    if (!isFeedConnected) {
      toast.warning(
        text('No Data Feed'),
        text('Cannot close positions while disconnected'),
      );

      return;
    }
    if (closePosition.isPending) {
      return;
    }
    closePosition.mutate(
      { positionId, accountId },
      {
        onSuccess: () =>
          toast.success(text('Position Closed'), text('Position has been closed')),
        onError: (err: unknown) =>
          toast.error(text('Close Failed'), getErrorMessage(err)),
      },
    );
  };

  const handlePartialClose = (positionId: string, quantity: number) => {
    if (!accountId || isDemo) {
      if (isDemo) {
        toast.warning(
          text('Demo Mode'),
          text('Trading actions are disabled in demo mode'),
        );
      }

      return;
    }
    if (!isFeedConnected) {
      toast.warning(
        text('No Data Feed'),
        text('Cannot close positions while disconnected'),
      );

      return;
    }
    if (closePosition.isPending) {
      return;
    }
    closePosition.mutate(
      { positionId, accountId, quantity },
      {
        onSuccess: () =>
          toast.success(
            text('Partial Close'),
            `${text('Closed')} ${quantity} ${text('lot(s) of the position')}`,
          ),
        onError: (err: unknown) =>
          toast.error(text('Partial Close Failed'), getErrorMessage(err)),
      },
    );
  };

  const handleCloseAll = () => {
    if (!accountId || isDemo) {
      if (isDemo) {
        toast.warning(
          text('Demo Mode'),
          text('Trading actions are disabled in demo mode'),
        );
      }

      return;
    }
    if (!isFeedConnected) {
      toast.warning(
        text('No Data Feed'),
        text('Cannot close positions while disconnected'),
      );

      return;
    }
    closeAllPositions.mutate(accountId, {
      onSuccess: () =>
        toast.success(text('All Closed'), text('All positions have been closed')),
      onError: (err: unknown) =>
        toast.error(text('Close All Failed'), getErrorMessage(err)),
    });
  };

  const ticks = useTradingStore((s) => (mt5Account ? noTicks : s.ticks));
  const livePending = useLiveTradingStore((s) => s.orders);
  const tradingMode = useLiveTradingStore((s) => s.mode);
  const openPositions = (isReplaying ? [] : (mt5Positions ?? positions))
    .filter((position) => position.quantity > 0)
    .map((p) => {
      const tick = ticks[p.symbolName];
      if (!tick) {
        return p;
      }

      return {
        ...p,
        currentPrice: computeLivePrice(p, tick),
        unrealizedPnl: computeLivePnl(p, tick),
      };
    });
  const pendingOrders = (isReplaying ? [] : mt5Account ? livePending : orders).filter(
    (order) => order.status === 'PENDING' || order.status === 'NEW',
  );
  const totalPnl = openPositions.reduce(
    (sum, position) => sum + (position.unrealizedPnl || 0),
    0,
  );

  const tabs: {
    key: typeof tab;
    label: string;
    icon: typeof Clock;
    count?: number;
  }[] = [
    {
      key: 'positions',
      label: t('positions'),
      icon: TrendingUp,
      count: isReplaying ? replayBook?.positions.length : openPositions.length,
    },
    {
      key: 'orders',
      label: t('orders'),
      icon: Clock,
      count: isReplaying ? replayBook?.orders.length : pendingOrders.length,
    },
    { key: 'history', label: t('tradeHistoryTab'), icon: History },
    { key: 'journal', label: t('journal'), icon: BookOpen },
    { key: 'news', label: t('news'), icon: Newspaper },
    ...(aiTraderEnabled
      ? [{ key: 'ai-trader' as const, label: t('aiTrader'), icon: Bot }]
      : []),
    { key: 'replay' as const, label: t('replay'), icon: History },
    { key: 'statistics' as const, label: t('statistics'), icon: BarChart3 },
  ];

  return (
    <div
      className={cn(
        'trading-panel terminal-bottom-panel md:max-h-none',
        tab === 'replay' ? 'max-h-[120px]' : 'max-h-[45vh]',
      )}
      style={{ height: expanded && tab !== 'replay' ? height : undefined }}
    >
      {/* Tab bar */}
      <div className="bottom-panel__header">
        <div
          role="tablist"
          aria-label={t('tradingPanels')}
          className="bottom-panel__tabs"
        >
          {tabs.map((t) => (
            <ControlButton
              key={t.key}
              type="button"
              role="tab"
              aria-label={t.label}
              aria-selected={expanded && tab === t.key}
              aria-controls="trading-bottom-panel-content"
              onClick={() => onTabChange(t.key)}
              className="bottom-panel__tab"
            >
              <t.icon
                className="bottom-panel__tab-icon"
                strokeWidth={1.7}
                aria-hidden="true"
              />
              <span className="bottom-panel__tab-label">{t.label}</span>
              {t.count !== undefined && t.count > 0 && (
                <span className="bottom-panel__count">{t.count}</span>
              )}
            </ControlButton>
          ))}

          {expanded &&
            !isReplaying &&
            !mt5Account &&
            activeAccount &&
            (tab === 'positions' || tab === 'orders' || tab === 'history') &&
            !(tab === 'positions' && openPositions.length > 0) && (
              <span className="bottom-panel__account">
                {activeAccount.label || accountId?.slice(0, 8)}
              </span>
            )}
        </div>
        {expanded &&
          tab === 'history' &&
          !isReplaying &&
          !historySessionId &&
          mt5Account && (
            <Switch
              label={t('tradeHistoryOnChart')}
              checked={historyOnChart}
              onChange={setTradeHistoryMarkers}
              className="bottom-panel__history-chart"
            />
          )}
        <span
          aria-label={t('tradingMode')}
          className="bottom-panel__mode"
        >
          {tab === 'statistics'
            ? t('backtests')
            : isReplaying
              ? t('replay')
              : tab === 'history' && historySessionId
                ? t('backtestHistory')
                : tradingMode === 'paper'
                  ? t('paperTrading')
                  : t('liveTrading')}
        </span>

        {onToggle && (
          <Tooltip
            content={expanded ? t('hideBottomPanel') : t('showBottomPanel')}
            placement="top"
            delay={180}
            closeDelay={0}
            offset={6}
            wrapTrigger
            triggerClassName="bottom-panel__toggle-trigger"
          >
            <ControlButton
              type="button"
              onClick={onToggle}
              aria-label={expanded ? t('hideBottomPanel') : t('showBottomPanel')}
              aria-expanded={expanded}
              aria-controls="trading-bottom-panel-content"
              className="bottom-panel__toggle"
            >
              <ChevronUp
                className="bottom-panel__toggle-icon"
                strokeWidth={1.7}
                aria-hidden="true"
              />
            </ControlButton>
          </Tooltip>
        )}
      </div>

      {expanded && (
        <>
          {!isReplaying &&
            !mt5Account &&
            tab === 'positions' &&
            openPositions.length > 0 && (
              <div className="bottom-panel__summary">
                <span className="bottom-panel__pnl">
                  P&L
                  <strong className={cn('font-mono font-medium', pnlClass(totalPnl))}>
                    {formatCurrency(totalPnl)}
                  </strong>
                </span>
                <ControlButton
                  type="button"
                  onClick={handleCloseAll}
                  disabled={closeAllPositions.isPending || isDemo || !isFeedConnected}
                  className="bottom-panel__close-all text-sell"
                >
                  {t('closeAll')}
                </ControlButton>
              </div>
            )}

          {/* Content */}
          <div
            id="trading-bottom-panel-content"
            role="tabpanel"
            aria-label={tabs.find((item) => item.key === tab)?.label ?? tab}
            className="bottom-panel__content"
            data-panel={tab}
            data-scroll-owner={
              !isReplaying &&
              mt5Account &&
              (tab === 'positions' || tab === 'orders' || tab === 'history') &&
              !(tab === 'history' && historySessionId)
                ? 'live-report'
                : 'panel'
            }
          >
            {isReplaying && (tab === 'positions' || tab === 'orders') && (
              <ReplayTradingPanel
                key={tab}
                report={tab}
              />
            )}
            {!isReplaying &&
              mt5Account &&
              (tab === 'positions' || tab === 'orders' || tab === 'history') &&
              !(tab === 'history' && historySessionId) && (
                <LiveTradingPanel
                  report={tab}
                  onSelectSymbol={onSelectPositionSymbol}
                />
              )}
            {tab === 'statistics' && (
              <ReplayTradingPanel
                report="statistics"
                sessionId={statisticsSessionId}
                onSessionChange={setStatisticsSessionId}
                onViewHistory={(id) => {
                  setHistorySessionId(id);
                  onTabChange('history');
                }}
              />
            )}
            {tab === 'history' && (isReplaying || historySessionId) && (
              <ReplayTradingPanel
                report="history"
                sessionId={historySessionId}
                toolbar={historySource}
              />
            )}
            {!isReplaying && !mt5Account && tab === 'positions' && (
              <PositionsTable
                positions={openPositions}
                onClose={handleClosePosition}
                onModify={
                  onModifyPosition as unknown as ((p: { id: string }) => void) | undefined
                }
                onPartialClose={handlePartialClose}
                onSelectSymbol={onSelectPositionSymbol}
              />
            )}
            {!isReplaying && !mt5Account && tab === 'orders' && (
              <OrdersTable
                orders={pendingOrders}
                onCancel={handleCancel}
                onModify={
                  onModifyOrder as unknown as
                    ((order: { id: string }) => void) | undefined
                }
                onSelectSymbol={onSelectOrderSymbol}
              />
            )}
            {!isReplaying && !mt5Account && !historySessionId && tab === 'history' && (
              <>
                {historySource && (
                  <div className="bottom-panel__history-toolbar">{historySource}</div>
                )}
                <TradeHistoryTable
                  accountId={accountId}
                  mt5History={mt5History}
                />
              </>
            )}
            {tab === 'journal' && (
              <TradeJournalPanel
                entries={journalEntries}
                isLoading={journalLoading}
                accountId={accountId}
                onCreateEntry={
                  onCreateJournal as unknown as (
                    data: Partial<{ notes: string; tags: string[] }> & {
                      notes: string;
                      tags: string[];
                    },
                  ) => void
                }
                onUpdateEntry={
                  onUpdateJournal as unknown as (
                    id: string,
                    data: Partial<{ notes: string; tags: string[] }> & {
                      notes: string;
                      tags: string[];
                    },
                  ) => void
                }
                onDeleteEntry={onDeleteJournal}
              />
            )}
            {tab === 'news' && <ForexFactoryNewsPanel symbol={newsSymbol} />}
            {tab === 'ai-trader' && <AiTraderPanel accountId={accountId} />}
            {tab === 'replay' && (
              <ReplayControls
                candles={replayCandles}
                timeframe={replayTimeframe}
                pickerActive={replayPickerActive}
                onTogglePicker={onToggleReplayPicker ?? (() => undefined)}
                onExit={onExitReplay ?? (() => undefined)}
                onStep={onReplayStep ?? (() => undefined)}
                timeline={replayTimeline}
                onStart={onStartReplay}
                onSelectStart={onSelectReplayStart}
                onRandomStart={onRandomReplayStart}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}

// ── Trade History Table ──────────────────────────────────────
function TradeHistoryTable({
  accountId,
  mt5History,
}: {
  accountId: string | null;
  mt5History?: ClosedPosition[] | null;
}) {
  const { t } = useI18n();
  const [page, setPage] = useState(1);
  const { data: closedData, isLoading } = useClosedPositions(accountId, page);
  const trades: ClosedPosition[] = (mt5History ?? closedData?.data) || [];
  const totalPages = mt5History ? 1 : closedData?.totalPages || 1;
  const accounts = useTradingStore((s) => s.accounts as AccountOption[]);
  const activeAccount = accounts.find((account) => account.id === accountId);

  const prevAccRef = useRef(accountId);
  useEffect(() => {
    if (prevAccRef.current !== accountId) {
      setPage(1);
      prevAccRef.current = accountId;
    }
  }, [accountId]);

  if (!accountId) {
    return <div className="bottom-panel__history-state">{t('selectAnAccount')}</div>;
  }
  if (isLoading) {
    return <div className="bottom-panel__history-state">{t('loading')}</div>;
  }
  if (trades.length === 0) {
    return (
      <div className="bottom-panel__history-state">
        {t('noTradeHistoryYet')}
        {!mt5History && activeAccount
          ? ` for ${activeAccount.label || accountId?.slice(0, 8)}`
          : ''}
      </div>
    );
  }

  return (
    <div className="bottom-panel__history">
      <table
        className="bottom-panel__history-table"
        aria-label={t('tradeHistory')}
      >
        <thead>
          <tr>
            <th scope="col">{t('closed')}</th>
            <th scope="col">{t('symbol')}</th>
            <th scope="col">{t('side')}</th>
            <th scope="col">{t('volume')}</th>
            <th scope="col">{t('entry')}</th>
            <th scope="col">{t('exit')}</th>
            <th scope="col">{t('commission')}</th>
            <th scope="col">{t('grossPnl')}</th>
            <th scope="col">{t('netPnl')}</th>
          </tr>
        </thead>
        <tbody>
          {trades.map((t) => {
            const comm = t.commission ?? 0;
            const gross = t.realizedPnl ?? 0;
            const net = gross - comm;

            return (
              <tr
                key={t.id}
                className="bottom-panel__history-row"
              >
                <td className="text-muted-foreground font-mono">
                  {formatDate(t.closedAt || t.openedAt)}
                </td>
                <td className="bottom-panel__history-symbol">{t.symbolName}</td>
                <td className={t.side === 'LONG' ? 'text-buy' : 'text-sell'}>{t.side}</td>
                <td className="font-mono">{t.quantity}</td>
                <td className="font-mono">
                  {t.entryPrice ? formatNumber(t.entryPrice, 5) : '--'}
                </td>
                <td className="font-mono">
                  {t.exitPrice ? formatNumber(t.exitPrice, 5) : '--'}
                </td>
                <td className="font-mono text-muted-foreground">
                  {comm > 0 ? `-${comm.toFixed(2)}` : '0.00'}
                </td>
                <td
                  className={cn(
                    'font-mono',
                    gross >= 0 ? 'text-success/70' : 'text-destructive/70',
                  )}
                >
                  {`${gross >= 0 ? '+' : ''}${gross.toFixed(2)}`}
                </td>
                <td className={cn('font-mono font-semibold', pnlClass(net))}>
                  {`${net >= 0 ? '+' : ''}${net.toFixed(2)}`}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {totalPages > 1 && (
        <div className="bottom-panel__pagination">
          <ControlButton
            onClick={() => setPage(Math.max(1, page - 1))}
            disabled={page <= 1}
            type="button"
            className="bottom-panel__page-button"
          >
            <TerminalText label={'Prev'} />
          </ControlButton>
          <span className="text-muted-foreground">
            {page} / {totalPages}
          </span>
          <ControlButton
            onClick={() => setPage(Math.min(totalPages, page + 1))}
            disabled={page >= totalPages}
            type="button"
            className="bottom-panel__page-button"
          >
            <TerminalText label={'Next'} />
          </ControlButton>
        </div>
      )}
    </div>
  );
}
