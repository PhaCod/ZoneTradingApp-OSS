import { Inbox, Settings2, X } from 'lucide-react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { Tooltip } from '../../../../../shared/ui/index.ts';
import { cn, formatDate, formatNumber } from '../../../lib/utils.ts';
import './orders-table.css';
import { useI18n } from '../../../../../shared/i18n/useI18n.ts';

interface OrderRow {
  id: string;
  symbolName: string;
  side: 'BUY' | 'SELL' | string;
  type: string;
  quantity: number;
  price?: number | null;
  stopPrice?: number | null;
  stopLoss?: number | null;
  takeProfit?: number | null;
  status: string;
  createdAt: string | Date;
}

export function OrdersTable({
  orders,
  onCancel,
  onModify,
  onSelectSymbol,
}: {
  orders: OrderRow[];
  onCancel: (id: string) => void;
  onModify?: (order: OrderRow) => void;
  onSelectSymbol?: (symbolName: string) => void;
}) {
  const { t } = useI18n();
  const empty = orders.length === 0;
  const columns = [
    t('symbol'),
    t('side'),
    'Type',
    t('lotsColumn'),
    t('entry'),
    t('stopLossShort'),
    t('takeProfitShort'),
    'Status',
    t('placed'),
    t('actions'),
  ];

  return (
    <section
      className="terminal-orders-report"
      aria-label={t('pendingOrders')}
    >
      <div
        className="orders-table-scroll"
        data-empty={empty}
      >
        <table
          className="terminal-orders-table"
          aria-label={t('orders')}
        >
          <colgroup>
            <col className="order-col-symbol" />
            <col className="order-col-side" />
            <col className="order-col-type" />
            <col span={4} />
            <col className="order-col-status" />
            <col className="order-col-time" />
            <col className="order-col-actions" />
          </colgroup>
          <thead>
            <tr>
              {columns.map((label) => (
                <th
                  scope="col"
                  key={label}
                >
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {orders.map((o) => (
              <tr
                key={o.id}
                data-selectable={Boolean(onSelectSymbol)}
                onClick={() => onSelectSymbol?.(o.symbolName)}
                onKeyDown={(e) => {
                  if (!onSelectSymbol || e.target !== e.currentTarget) {
                    return;
                  }
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectSymbol(o.symbolName);
                  }
                }}
                tabIndex={onSelectSymbol ? 0 : undefined}
              >
                <td className="order-symbol">{o.symbolName}</td>
                <td
                  className={cn(
                    'order-side',
                    o.side === 'BUY' ? 'text-buy' : 'text-sell',
                  )}
                >
                  {o.side}
                </td>
                <td className="order-type">{o.type}</td>
                <td>{o.quantity}</td>
                <td>
                  {o.price
                    ? formatNumber(o.price, 5)
                    : o.stopPrice
                      ? formatNumber(o.stopPrice, 5)
                      : 'MKT'}
                </td>
                <td>
                  {o.stopLoss ? (
                    <span className="text-sell">{formatNumber(o.stopLoss, 5)}</span>
                  ) : (
                    <span className="order-muted">—</span>
                  )}
                </td>
                <td>
                  {o.takeProfit ? (
                    <span className="text-buy">{formatNumber(o.takeProfit, 5)}</span>
                  ) : (
                    <span className="order-muted">—</span>
                  )}
                </td>
                <td className="order-status">{o.status}</td>
                <td className="order-time">{formatDate(o.createdAt)}</td>
                <td
                  className="order-actions-cell"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="order-actions">
                    {onModify && (
                      <Tooltip
                        content={t('modifyOrder')}
                        placement="top"
                        delay={180}
                        closeDelay={0}
                        offset={6}
                        wrapTrigger
                        triggerClassName="order-action-trigger"
                      >
                        <ControlButton
                          type="button"
                          aria-label={`${t('modifyOrder')} ${o.id}`}
                          className="order-action"
                          onClick={(e) => {
                            e.stopPropagation();
                            onModify(o);
                          }}
                        >
                          <Settings2
                            size={13}
                            strokeWidth={1.7}
                            aria-hidden="true"
                          />
                        </ControlButton>
                      </Tooltip>
                    )}
                    <Tooltip
                      content={t('cancelOrder')}
                      placement="top"
                      delay={180}
                      closeDelay={0}
                      offset={6}
                      wrapTrigger
                      triggerClassName="order-action-trigger"
                    >
                      <ControlButton
                        type="button"
                        aria-label={`${t('cancelOrder')} ${o.id}`}
                        className="order-action order-action--danger text-sell"
                        onClick={(e) => {
                          e.stopPropagation();
                          onCancel(o.id);
                        }}
                      >
                        <X
                          size={13}
                          strokeWidth={1.7}
                          aria-hidden="true"
                        />
                      </ControlButton>
                    </Tooltip>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {empty && (
        <div
          className="orders-empty-state"
          role="status"
        >
          <div className="orders-empty-message">
            <Inbox
              size={20}
              strokeWidth={1.4}
              aria-hidden="true"
            />
            <span>{t('noPendingOrders')}</span>
          </div>
        </div>
      )}
    </section>
  );
}
