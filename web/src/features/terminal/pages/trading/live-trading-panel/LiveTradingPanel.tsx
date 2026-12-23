import { AccountSummary } from './account-summary/AccountSummary.tsx';
import { PanelState } from '../../../components/panel-state/PanelState.tsx';
import './live-trading-panel.css';
import { Inbox, Settings2, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Tooltip } from '../../../../../shared/ui/index.ts';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { cn } from '../../../lib/utils.ts';
import {
  refreshLiveTrading,
  sendLiveTrade,
  useLiveTradingStore,
  type LiveAction,
  type LiveOrder,
} from '../../../services/liveTrading.ts';
import type { ReplayOrder } from '../../../services/replayBroker.ts';
import type { Position } from '../../../services/schemas.ts';
import { useTradingStore } from '../../../services/store/store.tsx';
import { matchesMarketSymbol } from '../../../../market-data/source.ts';
import { useLiveHistory } from '../trade-history-markers/history.ts';
import { OrderEditDialog } from '../order-edit-dialog/OrderEditDialog.tsx';
import { PartialCloseControl } from '../partial-close-control/PartialCloseControl.tsx';
import { TerminalText } from '../../../i18n/TerminalText.tsx';

const cell = 'report-cell';
const button = 'report-action';

function ActionTooltip({ content, children }: { content: string; children: ReactNode }) {
  return (
    <Tooltip
      content={content}
      placement="top"
      delay={180}
      closeDelay={0}
      offset={6}
      wrapTrigger
      triggerClassName="report-action-trigger"
    >
      {children}
    </Tooltip>
  );
}

export function LiveTradingPanel({
  report,
  onSelectSymbol,
}: {
  report: 'positions' | 'orders' | 'history';
  onSelectSymbol?: (symbol: string) => void;
}) {
  const account = useLiveTradingStore((s) => s.account);
  const mode = useLiveTradingStore((s) => s.mode);
  const positions = useLiveTradingStore((s) => s.positions);
  const orders = useLiveTradingStore((s) => s.orders);
  const connected = useLiveTradingStore((s) => s.connected);
  const error = useLiveTradingStore((s) => s.error);
  const symbols = useTradingStore((s) => s.symbols);
  const ticks = useTradingStore((s) => s.ticks);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [editing, setEditing] = useState<{
    item: ReplayOrder;
    pending: boolean;
  } | null>(null);
  useEffect(() => {
    setEditing(null);
    setActionError('');
  }, [account?.login, account?.server, account?.instanceId]);
  const ready = !!account?.tradingAllowed && !error && !busy;
  const act = async (action: LiveAction) => {
    if (busy) {
      throw new Error('Wait for the current MT5 request.');
    }
    setBusy(true);
    try {
      const result = await sendLiveTrade(action, account ?? undefined);
      setActionError('');

      return result;
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'MT5 request failed.');
      throw e;
    } finally {
      setBusy(false);
    }
  };
  const toEditItem = (item: Position | LiveOrder, pending: boolean): ReplayOrder => ({
    id: item.id,
    symbol: item.symbolName,
    side: pending
      ? (item as LiveOrder).side === 'BUY'
        ? 'BUY'
        : 'SELL'
      : (item as Position).side === 'LONG'
        ? 'BUY'
        : 'SELL',
    kind: pending ? (item as LiveOrder).type : 'MARKET',
    quantity: item.quantity,
    price: pending
      ? ((item as LiveOrder).price ?? (item as LiveOrder).stopPrice ?? undefined)
      : 'entryPrice' in item
        ? item.entryPrice
        : undefined,
    stopLoss: item.stopLoss,
    takeProfit: item.takeProfit,
    breakEvenTrigger: 'breakEvenTrigger' in item ? item.breakEvenTrigger : undefined,
    instrument: {
      symbol: item.symbolName,
      tickSize: symbols.find((s) => s.name === item.symbolName)?.tickSize ?? 0.00001,
      valuePerPrice: symbols.find((s) => s.name === item.symbolName)?.contractSize ?? 1,
      minLot: symbols.find((s) => s.name === item.symbolName)?.volumeMin ?? 0.01,
      lotStep: symbols.find((s) => s.name === item.symbolName)?.volumeStep ?? 0.01,
      maxLot: symbols.find((s) => s.name === item.symbolName)?.volumeMax ?? 1000,
    },
    createdAt: Date.now(),
    partialTakeProfits:
      'partialTakeProfits' in item ? item.partialTakeProfits : undefined,
  });
  const edit = (item: Position | LiveOrder, pending: boolean) =>
    setEditing({ item: toEditItem(item, pending), pending });
  const history = useLiveHistory(report === 'history');
  const lotsFor = (symbol: string) => {
    const info = symbols.find((s) => matchesMarketSymbol(s, symbol));

    return {
      minLot: info?.volumeMin ?? 0.01,
      lotStep: info?.volumeStep ?? 0.01,
    };
  };

  const empty =
    report === 'positions'
      ? positions.length === 0
      : report === 'orders'
        ? orders.length === 0
        : !history.data?.length;
  const emptyLabel =
    report === 'positions'
      ? 'No open positions.'
      : report === 'orders'
        ? 'No pending orders.'
        : 'No closed trades.';

  return (
    <div
      aria-label={`${mode === 'paper' ? 'Paper' : 'MT5'} ${report}`}
      className="terminal-trading-report"
    >
      <AccountSummary
        account={account}
        connected={connected}
        mode={mode}
        onRefresh={() =>
          void refreshLiveTrading().catch((reason) => setActionError(reason.message))
        }
      />
      {(actionError || error) && (
        <p
          role="alert"
          className="report-error text-destructive"
        >
          {actionError || error}
        </p>
      )}
      <OrderEditDialog
        item={editing?.item ?? null}
        open={!!editing}
        pending={editing?.pending}
        referencePrice={
          editing?.item
            ? editing.item.side === 'BUY'
              ? ticks[editing.item.symbol]?.ask
              : ticks[editing.item.symbol]?.bid
            : undefined
        }
        partialAllowed
        onOpenChange={(open) => {
          if (!open) {
            setEditing(null);
          }
        }}
        onSave={async (changes) => {
          const { partialTakeProfits, ...levels } = changes;
          if (editing?.pending) {
            await act({
              action: 'modify-order',
              ticket: Number(editing.item.id),
              ...levels,
              targets: partialTakeProfits,
            });
          } else {
            if (Object.keys(levels).length) {
              await act({
                action: 'modify-position',
                ticket: Number(editing?.item.id),
                ...levels,
              });
            }
            if (partialTakeProfits !== undefined) {
              await act({
                action: 'set-targets',
                ticket: Number(editing?.item.id),
                targets: partialTakeProfits,
              });
            }
          }
        }}
      />
      <div
        className="report-body"
        data-empty={empty}
      >
        <div
          className="report-table-scroll"
          data-empty={empty}
        >
          {report === 'positions' && (
            <table
              className="report-table report-table--positions"
              aria-label="Positions"
            >
              <colgroup>
                <col className="report-col-symbol" />
                <col className="report-col-side" />
                <col span={5} />
                <col className="report-col-actions" />
              </colgroup>
              <thead>
                <tr>
                  {[
                    'Symbol',
                    'Side / Lots',
                    'Entry',
                    'Current',
                    'SL',
                    'TP',
                    'P&L',
                    'Actions',
                  ].map((label) => (
                    <th
                      key={label}
                      scope="col"
                      className={cell}
                    >
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {positions.map((p) => (
                  <tr
                    key={p.id}
                    className="report-row"
                  >
                    <td className={cell}>
                      <ControlButton
                        type="button"
                        className="report-symbol"
                        onClick={() => onSelectSymbol?.(p.symbolName)}
                      >
                        {p.symbolName}
                      </ControlButton>
                    </td>
                    <td className={cell}>
                      <span className="report-side-lots">
                        <span className={p.side === 'LONG' ? 'text-buy' : 'text-sell'}>
                          {p.side}
                        </span>
                        <span>{p.quantity}</span>
                      </span>
                    </td>
                    <td className={cell}>{p.entryPrice}</td>
                    <td className={cell}>{p.currentPrice}</td>
                    <td className={cell}>{p.stopLoss ?? '—'}</td>
                    <td className={cell}>{p.takeProfit ?? '—'}</td>
                    <td
                      className={cn(
                        cell,
                        'report-pnl',
                        p.unrealizedPnl >= 0 ? 'text-buy' : 'text-sell',
                      )}
                    >
                      {p.unrealizedPnl.toFixed(2)}
                    </td>
                    <td className="report-actions-cell">
                      <div className="report-actions">
                        <ActionTooltip content="Modify position">
                          <ControlButton
                            type="button"
                            aria-label={`Modify ${mode === 'paper' ? 'paper' : 'MT5'} position ${p.id}`}
                            className={button}
                            disabled={!ready}
                            onClick={() => edit(p, false)}
                          >
                            <Settings2
                              size={13}
                              strokeWidth={1.7}
                              aria-hidden="true"
                            />
                          </ControlButton>
                        </ActionTooltip>
                        <ActionTooltip content="Move stop loss to entry (BE)">
                          <ControlButton
                            type="button"
                            className={cn(button, 'report-action--be')}
                            aria-label="Move stop loss to entry (BE)"
                            disabled={!ready}
                            onClick={() =>
                              void act({
                                action: 'modify-position',
                                ticket: Number(p.id),
                                stopLoss: p.entryPrice,
                              }).catch(() => {})
                            }
                          >
                            <TerminalText label={'BE'} />
                          </ControlButton>
                        </ActionTooltip>
                        <PartialCloseControl
                          label={`Partial close ${mode === 'paper' ? 'paper' : 'MT5'} ${p.id}`}
                          quantity={p.quantity}
                          instrument={lotsFor(p.symbolName)}
                          disabled={!ready}
                          onClose={(quantity) =>
                            act({
                              action: 'close',
                              ticket: Number(p.id),
                              quantity,
                            })
                          }
                        />
                        <ActionTooltip content="Close position">
                          <ControlButton
                            type="button"
                            aria-label={`Close ${mode === 'paper' ? 'paper' : 'MT5'} position ${p.id}`}
                            className={cn(button, 'report-action--danger text-sell')}
                            disabled={!ready}
                            onClick={() =>
                              void act({
                                action: 'close',
                                ticket: Number(p.id),
                              }).catch(() => {})
                            }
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
          )}
          {report === 'orders' && (
            <table
              className="report-table report-table--orders"
              aria-label="Orders"
            >
              <colgroup>
                <col className="report-order-col-symbol" />
                <col className="report-order-col-type" />
                <col span={4} />
                <col className="report-order-col-actions" />
              </colgroup>
              <thead>
                <tr>
                  {['Symbol', 'Type', 'Lots', 'Entry', 'SL', 'TP', 'Actions'].map(
                    (label) => (
                      <th
                        key={label}
                        scope="col"
                        className={cell}
                      >
                        {label}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => (
                  <tr
                    key={o.id}
                    className="report-row"
                  >
                    <td className={cn(cell, 'report-order-symbol')}>{o.symbolName}</td>
                    <td className={cell}>
                      <span className="report-order-type">
                        <span className={o.side === 'BUY' ? 'text-buy' : 'text-sell'}>
                          {o.side}
                        </span>
                        <span>{o.type}</span>
                      </span>
                    </td>
                    <td className={cell}>{o.quantity}</td>
                    <td className={cell}>{o.price ?? o.stopPrice}</td>
                    <td className={cell}>{o.stopLoss ?? '—'}</td>
                    <td className={cell}>{o.takeProfit ?? '—'}</td>
                    <td className="report-actions-cell">
                      <div className="report-actions">
                        <ActionTooltip content="Modify order">
                          <ControlButton
                            type="button"
                            className={button}
                            aria-label={`Modify ${mode === 'paper' ? 'paper' : 'MT5'} pending ${o.id}`}
                            disabled={!ready}
                            onClick={() => edit(o, true)}
                          >
                            <Settings2
                              size={13}
                              strokeWidth={1.7}
                              aria-hidden="true"
                            />
                          </ControlButton>
                        </ActionTooltip>
                        <ActionTooltip content="Cancel order">
                          <ControlButton
                            type="button"
                            aria-label={`Cancel ${mode === 'paper' ? 'paper' : 'MT5'} pending ${o.id}`}
                            className={cn(button, 'report-action--danger text-sell')}
                            disabled={!ready}
                            onClick={() =>
                              void act({
                                action: 'cancel',
                                ticket: Number(o.id),
                              }).catch(() => {})
                            }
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
          )}
          {report === 'history' && (
            <table
              className="report-table report-table--history"
              aria-label="History"
            >
              <thead>
                <tr>
                  {['Symbol', 'Side', 'Lots', 'Exit', 'P&L', 'Fees', 'Closed'].map(
                    (label) => (
                      <th
                        key={label}
                        scope="col"
                        className={cell}
                      >
                        {label}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {history.data?.map((deal) => (
                  <tr key={deal.id}>
                    <td className={cell}>{deal.symbolName}</td>
                    <td className={cell}>{deal.side}</td>
                    <td className={cell}>{deal.quantity}</td>
                    <td className={cell}>{deal.exitPrice}</td>
                    <td className={cell}>{deal.realizedPnl}</td>
                    <td className={cell}>{deal.commission}</td>
                    <td className={cell}>
                      {deal.closedAt ? new Date(deal.closedAt).toLocaleString() : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        {empty && (
          <div
            className="report-empty-state"
            data-status={
              report === 'history' && (history.isPending || history.isError)
                ? 'query'
                : 'empty'
            }
          >
            {report === 'history' && (history.isPending || history.isError) ? (
              <PanelState
                compact
                loading={history.isPending}
                error={history.isError}
                title={
                  history.isPending
                    ? 'Loading trade history…'
                    : 'Trade history unavailable.'
                }
                description={
                  history.isError ? 'Try refreshing the account connection.' : undefined
                }
                action={
                  history.isError
                    ? { label: 'Retry', onPress: () => void history.refetch() }
                    : undefined
                }
              />
            ) : (
              <div
                className="report-empty-message"
                role="status"
              >
                <Inbox
                  size={20}
                  strokeWidth={1.4}
                  aria-hidden="true"
                />
                <span>{emptyLabel}</span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
