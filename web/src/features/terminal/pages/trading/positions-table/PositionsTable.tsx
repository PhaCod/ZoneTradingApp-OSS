import { Check, Scissors, Settings2, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { Tooltip } from '../../../../../shared/ui/index.ts';
import {
  cn,
  formatCurrency,
  formatDate,
  formatNumber,
  pnlClass,
} from '../../../lib/utils.ts';
import './positions-table.css';
import { useI18n } from '../../../../../shared/i18n/useI18n.ts';

interface PositionRow {
  id: string;
  symbolName: string;
  side: 'LONG' | 'SHORT' | string;
  quantity: number;
  entryPrice: number;
  currentPrice?: number | null;
  unrealizedPnl: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
  openedAt: string | Date;
}

function PositionAction({
  label,
  children,
  onClick,
  tone,
  disabled,
}: {
  label: string;
  children: ReactNode;
  onClick: () => void;
  tone?: 'danger' | 'confirm';
  disabled?: boolean;
}) {
  return (
    <Tooltip
      content={label}
      placement="top"
      delay={180}
      closeDelay={0}
      offset={6}
      wrapTrigger
      triggerClassName="position-action-trigger"
    >
      <ControlButton
        type="button"
        aria-label={label}
        className="position-action"
        data-tone={tone}
        disabled={disabled}
        onClick={(event) => {
          event.stopPropagation();
          onClick();
        }}
      >
        {children}
      </ControlButton>
    </Tooltip>
  );
}

export function PositionsTable({
  positions,
  onClose,
  onModify,
  onPartialClose,
  onSelectSymbol,
}: {
  positions: PositionRow[];
  onClose: (id: string) => void;
  onModify?: (p: PositionRow) => void;
  onPartialClose?: (id: string, quantity: number) => void;
  onSelectSymbol?: (symbolName: string) => void;
}) {
  const { t } = useI18n();
  const [partialCloseId, setPartialCloseId] = useState<string | null>(null);
  const [partialQty, setPartialQty] = useState('');

  if (positions.length === 0) {
    return <div className="positions-table-empty">{t('noOpenPositions')}</div>;
  }

  const handlePartialSubmit = (positionId: string, maxQty: number) => {
    const qty = parseFloat(partialQty);
    if (!qty || qty <= 0 || qty >= maxQty) {
      return;
    }
    onPartialClose?.(positionId, qty);
    setPartialCloseId(null);
    setPartialQty('');
  };

  const cancelPartial = () => {
    setPartialCloseId(null);
    setPartialQty('');
  };

  return (
    <table
      className="terminal-positions-table"
      aria-label={t('openPositions')}
    >
      <thead>
        <tr>
          {[
            t('symbol'),
            t('side'),
            t('quantity'),
            t('entry'),
            t('current'),
            'P&L',
            t('stopLossShort'),
            t('takeProfitShort'),
            t('time'),
            t('actions'),
          ].map((label) => (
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
        {positions.map((p) => (
          <tr
            key={p.id}
            data-selectable={Boolean(onSelectSymbol)}
            onClick={() => onSelectSymbol?.(p.symbolName)}
            onKeyDown={(e) => {
              if (!onSelectSymbol || e.target !== e.currentTarget) {
                return;
              }
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSelectSymbol(p.symbolName);
              }
            }}
            tabIndex={onSelectSymbol ? 0 : undefined}
          >
            <td className="position-symbol">{p.symbolName}</td>
            <td className={p.side === 'LONG' ? 'text-buy' : 'text-sell'}>{p.side}</td>
            <td>{p.quantity}</td>
            <td>{formatNumber(p.entryPrice, 5)}</td>
            <td>{p.currentPrice ? formatNumber(p.currentPrice, 5) : '--'}</td>
            <td className={cn('position-pnl', pnlClass(p.unrealizedPnl))}>
              {p.unrealizedPnl >= 0 ? '+' : ''}
              {formatCurrency(p.unrealizedPnl)}
            </td>
            <td className="text-sell">
              {p.stopLoss ? formatNumber(p.stopLoss, 5) : '--'}
            </td>
            <td className="text-buy">
              {p.takeProfit ? formatNumber(p.takeProfit, 5) : '--'}
            </td>
            <td className="position-time">{formatDate(p.openedAt)}</td>
            <td
              className="position-actions-cell"
              onClick={(event) => event.stopPropagation()}
            >
              {partialCloseId === p.id ? (
                <div className="position-actions">
                  <ControlInput
                    type="number"
                    value={partialQty}
                    aria-label={t('lotsToClose')}
                    onChange={(e) => setPartialQty(e.target.value)}
                    placeholder={t('lots')}
                    min={0.01}
                    max={p.quantity - 0.01}
                    step="any"
                    className="position-partial-input"
                    autoFocus
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handlePartialSubmit(p.id, p.quantity);
                      }
                      if (e.key === 'Escape') {
                        cancelPartial();
                      }
                    }}
                  />
                  <PositionAction
                    label={t('confirmPartialClose')}
                    tone="confirm"
                    disabled={
                      !(parseFloat(partialQty) > 0 && parseFloat(partialQty) < p.quantity)
                    }
                    onClick={() => handlePartialSubmit(p.id, p.quantity)}
                  >
                    <Check
                      size={13}
                      strokeWidth={1.7}
                      aria-hidden="true"
                    />
                  </PositionAction>
                  <PositionAction
                    label={t('cancelPartialClose')}
                    onClick={cancelPartial}
                  >
                    <X
                      size={13}
                      strokeWidth={1.7}
                      aria-hidden="true"
                    />
                  </PositionAction>
                </div>
              ) : (
                <div className="position-actions">
                  {onModify && (
                    <PositionAction
                      label={t('modifyPosition')}
                      onClick={() => onModify(p)}
                    >
                      <Settings2
                        size={13}
                        strokeWidth={1.7}
                        aria-hidden="true"
                      />
                    </PositionAction>
                  )}
                  {onPartialClose && p.quantity > 1 && (
                    <PositionAction
                      label={t('partialClose')}
                      onClick={() => {
                        setPartialCloseId(p.id);
                        setPartialQty('');
                      }}
                    >
                      <Scissors
                        size={13}
                        strokeWidth={1.7}
                        aria-hidden="true"
                      />
                    </PositionAction>
                  )}
                  <PositionAction
                    label={t('closePosition')}
                    tone="danger"
                    onClick={() => onClose(p.id)}
                  >
                    <X
                      size={13}
                      strokeWidth={1.7}
                      aria-hidden="true"
                    />
                  </PositionAction>
                </div>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
