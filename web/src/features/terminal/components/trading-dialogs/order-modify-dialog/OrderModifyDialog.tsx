import { SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { useInstrumentLabels } from '../../../hooks/useInstrumentLabels.ts';
import { useSymbolPriceOffset } from '../../../hooks/useSymbolPriceOffset.ts';
import { cn, formatNumber } from '../../../lib/utils.ts';
import { orderPriceInput, smartBrokerPrice } from '../../../pages/trading/smartPrice.ts';
import { getPipDigits } from '../../../pages/trading/utils.ts';
import { api } from '../../../services/api.ts';
import { useTradingStore } from '../../../services/store/store.tsx';
import { toast } from '../../../services/toast.ts';
import { Button } from '../../ui/button/button.tsx';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { TerminalText } from '../../../i18n/TerminalText.tsx';

interface OrderModifyDialogProps {
  order: {
    id: string;
    symbolName: string;
    side: string;
    type: string;
    quantity: number;
    price?: number | null;
    stopPrice?: number | null;
    takeProfit?: number | null;
    stopLoss?: number | null;
  } | null;
  onClose: () => void;
  onSaved: () => void;
  tick?: { bid: number; ask: number };
}

export function OrderModifyDialog({
  order,
  onClose,
  onSaved,
  tick,
}: OrderModifyDialogProps) {
  const text = useTerminalText();
  const priceOffset = useSymbolPriceOffset(order?.symbolName ?? '');
  const symbols = useTradingStore((state) => state.symbols);
  const info = useMemo(
    () =>
      order ? symbols.find((symbol) => symbol.name === order.symbolName) : undefined,
    [symbols, order?.symbolName],
  );
  const { unitLabelCap, isFutures } = useInstrumentLabels();
  const [price, setPrice] = useState('');
  const [quantity, setQuantity] = useState('');
  const [tp, setTp] = useState('');
  const [sl, setSl] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (order) {
      setPrice(
        order.price != null
          ? orderPriceInput(order.price, priceOffset)
          : order.stopPrice != null
            ? orderPriceInput(order.stopPrice, priceOffset)
            : '',
      );
      setQuantity(String(order.quantity));
      setTp(orderPriceInput(order.takeProfit, priceOffset));
      setSl(orderPriceInput(order.stopLoss, priceOffset));
    }
  }, [order, priceOffset]);

  if (!order) {
    return null;
  }

  const handleSave = async () => {
    setSaving(true);
    try {
      const modifications: {
        price?: number;
        quantity?: number;
        takeProfit?: number | null;
        stopLoss?: number | null;
      } = {};
      const digits = getPipDigits(info, order.symbolName);
      const reference = order.side === 'BUY' ? tick?.ask : tick?.bid;
      const convert = (value: string, higher: boolean, original?: number | null) =>
        smartBrokerPrice(
          value,
          reference,
          higher,
          digits,
          info?.tickSize ?? 10 ** -digits,
          priceOffset,
          original,
        );
      const newPrice = convert(
        price,
        order.type === 'STOP' ? order.side === 'BUY' : order.side === 'SELL',
        order.price ?? order.stopPrice,
      );
      const newQty = parseFloat(quantity);
      const newTp = tp ? convert(tp, order.side === 'BUY', order.takeProfit) : null;
      const newSl = sl ? convert(sl, order.side === 'SELL', order.stopLoss) : null;
      if (!newPrice || (tp && !newTp) || (sl && !newSl)) {
        throw new Error('Enter valid chart prices or smart values.');
      }

      if (!isNaN(newPrice) && newPrice > 0) {
        modifications.price = newPrice;
      }
      if (!isNaN(newQty) && newQty > 0 && newQty !== order.quantity) {
        modifications.quantity = newQty;
      }
      if (tp !== '' && newTp !== order.takeProfit) {
        modifications.takeProfit = newTp;
      }
      if (sl !== '' && newSl !== order.stopLoss) {
        modifications.stopLoss = newSl;
      }
      if (tp === '' && order.takeProfit != null) {
        modifications.takeProfit = null;
      }
      if (sl === '' && order.stopLoss != null) {
        modifications.stopLoss = null;
      }

      if (Object.keys(modifications).length === 0) {
        toast.info('No Changes', 'No modifications to apply');
        setSaving(false);

        return;
      }

      await api.modifyOrder(order.id, modifications);
      toast.success('Order Modified', 'Pending order has been updated');
      onSaved();
    } catch (err: unknown) {
      const e = err as { code?: string; message?: string };
      if (e?.code === 'REQUEST_TIMEOUT') {
        toast.error(
          'Request Timed Out',
          "The server didn't respond in time. Check your connection and try again.",
        );
      } else {
        toast.error('Modify Failed', e?.message || 'Could not modify order');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div
        className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm"
        onClick={onClose}
      />
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
        <div className="w-full max-w-sm bg-card border border-border rounded-xl shadow-2xl overflow-hidden">
          <div
            className={cn(
              'px-5 py-3 border-b flex items-center justify-between',
              order.side === 'BUY'
                ? 'bg-buy/10 border-buy/20'
                : 'bg-sell/10 border-sell/20',
            )}
          >
            <h3 className="text-sm font-semibold flex items-center gap-2">
              <SlidersHorizontal className="h-4 w-4" />
              {text('Modify order')} {order.side} {order.type} — {order.symbolName}
            </h3>
            <ControlButton
              onClick={onClose}
              className="text-muted-foreground hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </ControlButton>
          </div>

          <div className="px-5 py-4 space-y-3">
            <div>
              <label className="text-[10px] text-muted-foreground uppercase tracking-wider">
                {text('Price')}
              </label>
              <ControlInput
                type="number"
                value={price}
                aria-label={text('Order entry price')}
                onChange={(e) => setPrice(e.target.value)}
                className="w-full mt-1 text-sm font-mono"
                step="0.00001"
              />
            </div>
            <div>
              <label className="text-[10px] text-muted-foreground uppercase tracking-wider">
                {text('Quantity')} ({unitLabelCap})
              </label>
              <ControlInput
                type="number"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                className="w-full mt-1 text-sm font-mono"
                step={isFutures ? '1' : '0.01'}
                min={isFutures ? '1' : '0.01'}
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[10px] text-muted-foreground uppercase tracking-wider">
                  {text('Take Profit')}
                </label>
                <ControlInput
                  type="number"
                  value={tp}
                  aria-label={text('Order take profit')}
                  onChange={(e) => setTp(e.target.value)}
                  className="w-full mt-1 text-sm font-mono"
                  step="0.00001"
                />
              </div>
              <div>
                <label className="text-[10px] text-muted-foreground uppercase tracking-wider">
                  {text('Stop Loss')}
                </label>
                <ControlInput
                  type="number"
                  value={sl}
                  aria-label={text('Order stop loss')}
                  onChange={(e) => setSl(e.target.value)}
                  className="w-full mt-1 text-sm font-mono"
                  step="0.00001"
                />
              </div>
            </div>

            {tick && (
              <div className="text-[10px] text-muted-foreground flex gap-3">
                <span>
                  <TerminalText label={'Bid:'} />{' '}
                  <span className="font-mono text-sell">
                    {formatNumber(tick.bid + priceOffset, 5)}
                  </span>
                </span>
                <span>
                  <TerminalText label={'Ask:'} />{' '}
                  <span className="font-mono text-buy">
                    {formatNumber(tick.ask + priceOffset, 5)}
                  </span>
                </span>
              </div>
            )}
          </div>

          <div className="px-5 py-3 border-t border-border/40 flex gap-2">
            <Button
              variant="outline"
              className="flex-1"
              onClick={onClose}
            >
              <TerminalText label={'Cancel'} />
            </Button>
            <Button
              variant="default"
              className="flex-1"
              onClick={handleSave}
              disabled={saving}
              loading={saving}
            >
              <TerminalText label={saving ? 'Saving...' : 'Save Changes'} />
            </Button>
          </div>
        </div>
      </div>
    </>
  );
}
