import { TrendingDown, TrendingUp } from 'lucide-react';
import { useInstrumentLabels } from '../../../hooks/useInstrumentLabels.ts';
import { useSymbolPriceOffset } from '../../../hooks/useSymbolPriceOffset.ts';
import { cn, formatCurrency, formatNumber } from '../../../lib/utils.ts';
import { ConfirmationDialog } from '../../../../../shared/ui/index.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { marketSymbolCode } from '../../../../market-data/source.ts';

interface OrderConfirmDialogProps {
  isOpen: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  order: {
    symbol: string;
    side: 'BUY' | 'SELL';
    type: string;
    quantity: number;
    price?: number;
    stopPrice?: number;
    takeProfit?: number;
    stopLoss?: number;
  } | null;
  tick?: { bid: number; ask: number };
  symbolInfo?: {
    digits?: number;
    pip?: number;
    contractSize?: number;
    marginPercent?: number;
    commission?: number;
    [key: string]: unknown;
  } | null;
  loading?: boolean;
}

export function OrderConfirmDialog({
  isOpen,
  onConfirm,
  onCancel,
  order,
  tick,
  symbolInfo,
  loading,
}: OrderConfirmDialogProps) {
  const text = useTerminalText();
  const { formatQty } = useInstrumentLabels();
  const priceOffset = useSymbolPriceOffset(order?.symbol ?? '');
  if (!isOpen || !order) {
    return null;
  }

  const executionPrice =
    order.type === 'MARKET'
      ? order.side === 'BUY'
        ? tick?.ask
        : tick?.bid
      : order.price || order.stopPrice;

  const marginRequired =
    executionPrice && symbolInfo
      ? order.quantity *
        (symbolInfo.contractSize || 100000) *
        executionPrice *
        ((symbolInfo.marginPercent || 1) / 100)
      : null;

  const commission = symbolInfo ? (symbolInfo.commission || 0) * order.quantity : null;

  const tpPnl =
    order.takeProfit && executionPrice
      ? (order.side === 'BUY'
          ? order.takeProfit - executionPrice
          : executionPrice - order.takeProfit) *
        order.quantity *
        (symbolInfo?.contractSize || 100000)
      : null;

  const slPnl =
    order.stopLoss && executionPrice
      ? (order.side === 'BUY'
          ? order.stopLoss - executionPrice
          : executionPrice - order.stopLoss) *
        order.quantity *
        (symbolInfo?.contractSize || 100000)
      : null;

  return (
    <ConfirmationDialog
      isOpen={isOpen}
      title={text(order.side === 'BUY' ? 'Confirm buy order' : 'Confirm sell order')}
      busy={loading}
      onCancel={onCancel}
      onConfirm={onConfirm}
      cancelLabel={text('Cancel')}
      closeLabel={text('Close confirmation')}
      confirmLabel={text(
        loading
          ? 'Placing order\u2026'
          : order.side === 'BUY'
            ? 'Confirm buy'
            : 'Confirm sell',
      )}
    >
      <div
        className="confirmation-dialog__summary"
        data-tone={order.side === 'BUY' ? 'success' : 'danger'}
      >
        <span
          className="confirmation-dialog__summary-icon"
          aria-hidden="true"
        >
          {order.side === 'BUY' ? <TrendingUp size={16} /> : <TrendingDown size={16} />}
        </span>
        <div className="confirmation-dialog__identity">
          <strong>{marketSymbolCode(order.symbol)}</strong>
          <span>
            {text(order.side === 'BUY' ? 'Buy' : 'Sell')} &middot;{' '}
            {text(order.type.toLowerCase())}
          </span>
        </div>
        <strong className="confirmation-dialog__amount">
          {formatQty(order.quantity)}
        </strong>
      </div>
      <dl className="confirmation-dialog__details">
        <Row
          label={text('Symbol')}
          value={marketSymbolCode(order.symbol)}
          bold
        />
        <Row
          label={text('Side')}
          value={order.side}
          valueClass={order.side === 'BUY' ? 'text-buy' : 'text-sell'}
        />
        <Row
          label={text('Type')}
          value={order.type}
        />
        <Row
          label={text('Volume')}
          value={formatQty(order.quantity)}
        />
        {executionPrice && (
          <Row
            label={text('Price')}
            value={formatNumber(executionPrice + priceOffset, 5)}
          />
        )}
        {order.takeProfit && (
          <Row
            label={text('Take Profit')}
            value={formatNumber(order.takeProfit + priceOffset, 5)}
            extra={
              tpPnl !== null
                ? `(${tpPnl >= 0 ? '+' : ''}${formatCurrency(tpPnl)})`
                : undefined
            }
            valueClass="text-buy"
          />
        )}
        {order.stopLoss && (
          <Row
            label={text('Stop Loss')}
            value={formatNumber(order.stopLoss + priceOffset, 5)}
            extra={
              slPnl !== null
                ? `(${slPnl >= 0 ? '+' : ''}${formatCurrency(slPnl)})`
                : undefined
            }
            valueClass="text-sell"
          />
        )}
        {marginRequired !== null && (
          <Row
            label={text('Margin Required')}
            value={formatCurrency(marginRequired)}
          />
        )}
        {commission !== null && (
          <Row
            label={text('Commission')}
            value={formatCurrency(commission)}
          />
        )}
      </dl>
    </ConfirmationDialog>
  );
}

function Row({
  label,
  value,
  valueClass,
  bold,
  extra,
}: {
  label: string;
  value: string;
  valueClass?: string;
  bold?: boolean;
  extra?: string;
}) {
  return (
    <>
      <dt>{label}</dt>
      <dd className={cn(valueClass, bold && 'font-semibold')}>
        {value}
        {extra && <small>{extra}</small>}
      </dd>
    </>
  );
}
