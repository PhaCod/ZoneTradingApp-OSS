import {
  ArrowLeftRight,
  Shield,
  SlidersHorizontal,
  Target,
  TrendingDown,
  TrendingUp,
  WifiOff,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { useInstrumentLabels } from '../../../hooks/useInstrumentLabels.ts';
import { useSymbolPriceOffset } from '../../../hooks/useSymbolPriceOffset.ts';
import { cn, formatCurrency, formatNumber } from '../../../lib/utils.ts';
import { orderPriceInput, smartBrokerPrice } from '../../../pages/trading/smartPrice.ts';
import { getPipDigits } from '../../../pages/trading/utils.ts';
import { api } from '../../../services/api.ts';
import { useTradingStore } from '../../../services/store/store.tsx';
import { toast } from '../../../services/toast.ts';
import { Button } from '../../ui/button/button.tsx';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { TerminalText } from '../../../i18n/TerminalText.tsx';

interface Position {
  id: string;
  symbolName: string;
  side: string;
  quantity: number;
  entryPrice: number;
  currentPrice?: number;
  unrealizedPnl?: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
  openedAt: string;
  /** Units per contract/lot. Defaults to 100000 (forex) when not provided. */
  contractSize?: number;
}

interface PositionModifyDialogProps {
  position: Position | null;
  onClose: () => void;
  onSaved: () => void;
  tick?: { bid: number; ask: number };
  isFeedConnected?: boolean;
}

export function PositionModifyDialog({
  position,
  onClose,
  onSaved,
  tick,
  isFeedConnected = true,
}: PositionModifyDialogProps) {
  const text = useTerminalText();
  const priceOffset = useSymbolPriceOffset(position?.symbolName ?? '');
  const symbols = useTradingStore((state) => state.symbols);
  const info = useMemo(
    () =>
      position
        ? symbols.find((symbol) => symbol.name === position.symbolName)
        : undefined,
    [symbols, position?.symbolName],
  );
  const { formatQty, unitLabel, isFutures, instrumentType } = useInstrumentLabels();
  const [tp, setTp] = useState('');
  const [sl, setSl] = useState('');
  const [partialQty, setPartialQty] = useState('');
  const [saving, setSaving] = useState(false);
  const [activeTab, setActiveTab] = useState<'modify' | 'partial'>('modify');

  // BUG-62 FIX: Reinitialize form fields when the selected position changes.
  // Previously used useState() callback which only runs on initial mount,
  // meaning switching positions kept stale TP/SL values.
  useEffect(() => {
    if (position) {
      setTp(orderPriceInput(position.takeProfit, priceOffset));
      setSl(orderPriceInput(position.stopLoss, priceOffset));
      setPartialQty('');
    }
  }, [position, priceOffset]);

  if (!position) {
    return null;
  }

  const currentPrice = tick
    ? position.side === 'LONG'
      ? tick.bid
      : tick.ask
    : position.currentPrice || position.entryPrice;

  const pnlPerUnit =
    position.side === 'LONG'
      ? currentPrice - position.entryPrice
      : position.entryPrice - currentPrice;
  const digits = getPipDigits(info, position.symbolName);
  const tpVal = tp.trim()
    ? smartBrokerPrice(
        tp,
        currentPrice,
        position.side === 'LONG',
        digits,
        info?.tickSize ?? 10 ** -digits,
        priceOffset,
        position.takeProfit,
      )
    : NaN;
  const slVal = sl.trim()
    ? smartBrokerPrice(
        sl,
        currentPrice,
        position.side !== 'LONG',
        digits,
        info?.tickSize ?? 10 ** -digits,
        priceOffset,
        position.stopLoss,
      )
    : NaN;

  const handleModify = async () => {
    if (!isFeedConnected) {
      toast.error(
        'No Data Feed',
        'Cannot modify positions while disconnected from the data feed',
      );

      return;
    }
    const mods: { takeProfit?: number | null; stopLoss?: number | null } = {};
    if ((tp && !tpVal) || (sl && !slVal)) {
      toast.error('Invalid price', 'Enter valid chart prices or smart values.');

      return;
    }
    // Empty string means "remove this level". Non-empty means "set to this value".
    // We only send the field if it actually changed from the persisted value.
    if (tp === '' && position.takeProfit != null) {
      mods.takeProfit = null; // removal
    } else if (tp !== '' && tpVal !== position.takeProfit) {
      mods.takeProfit = tpVal;
    }
    if (sl === '' && position.stopLoss != null) {
      mods.stopLoss = null; // removal
    } else if (sl !== '' && slVal !== position.stopLoss) {
      mods.stopLoss = slVal;
    }
    if (Object.keys(mods).length === 0) {
      toast.info('No Changes', 'No modifications to apply');

      return;
    }
    setSaving(true);
    try {
      await api.modifyPosition(position.id, mods);
      toast.success('Position Modified', 'TP/SL updated successfully');
      onSaved();
      onClose();
    } catch (err: unknown) {
      const e = err as { code?: string; message?: string };
      if (e?.code === 'REQUEST_TIMEOUT') {
        toast.error(
          'Request Timed Out',
          "The server didn't respond in time. Check your connection and try again.",
        );
      } else {
        toast.error('Modify Failed', e.message || 'Could not modify position');
      }
    } finally {
      setSaving(false);
    }
  };

  const handlePartialClose = async () => {
    if (!isFeedConnected) {
      toast.error(
        'No Data Feed',
        'Cannot close positions while disconnected from the data feed',
      );

      return;
    }
    const qty = parseFloat(partialQty);
    if (isNaN(qty) || qty <= 0 || qty > position.quantity) {
      toast.warning(
        'Invalid Quantity',
        `Enter a value between 0.01 and ${position.quantity}`,
      );

      return;
    }
    setSaving(true);
    try {
      await api.closePosition(position.id, qty);
      toast.success(
        'Partial Close',
        `Closed ${formatQty(qty)} of ${formatQty(position.quantity)}`,
      );
      onSaved();
      onClose();
    } catch (err: unknown) {
      const e = err as { code?: string; message?: string };
      if (e?.code === 'REQUEST_TIMEOUT') {
        toast.error(
          'Request Timed Out',
          "The server didn't respond in time. Check your connection and try again.",
        );
      } else {
        toast.error('Close Failed', e.message || 'Could not partially close position');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSetBreakeven = () => {
    setSl(orderPriceInput(position.entryPrice, priceOffset));
    toast.info('Breakeven', 'Stop Loss set to entry price — click Save to apply');
  };

  // Risk/reward calculation
  const riskReward =
    tpVal > 0 && slVal > 0 && slVal !== position.entryPrice
      ? Math.abs((tpVal - position.entryPrice) / (position.entryPrice - slVal))
      : null;

  // Estimated P&L at TP/SL — use per-instrument contractSize if available.
  const contractSize = position.contractSize ?? 100000;
  const tpPnl =
    tpVal > 0
      ? (position.side === 'LONG'
          ? tpVal - position.entryPrice
          : position.entryPrice - tpVal) *
        position.quantity *
        contractSize
      : null;
  const slPnl =
    slVal > 0
      ? (position.side === 'LONG'
          ? slVal - position.entryPrice
          : position.entryPrice - slVal) *
        position.quantity *
        contractSize
      : null;

  return (
    <>
      <div
        className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm"
        onClick={onClose}
      />
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-card border border-border rounded-xl shadow-2xl shadow-black/40 overflow-hidden">
          {/* Header */}
          <div className="flex items-center justify-between px-5 py-3 border-b border-border/60 bg-secondary/50">
            <div className="flex items-center gap-3">
              <div
                className={cn(
                  'p-1.5 rounded-lg',
                  position.side === 'LONG'
                    ? 'bg-buy/15 text-buy'
                    : 'bg-sell/15 text-sell',
                )}
              >
                {position.side === 'LONG' ? (
                  <TrendingUp className="h-4 w-4" />
                ) : (
                  <TrendingDown className="h-4 w-4" />
                )}
              </div>
              <div>
                <h3 className="text-sm font-semibold">
                  <TerminalText label={'Modify'} /> {position.symbolName}
                </h3>
                <p className="text-[10px] text-muted-foreground">
                  {position.side} {position.quantity} @{' '}
                  {formatNumber(position.entryPrice + priceOffset, 5)}
                </p>
              </div>
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 w-7 p-0"
              onClick={onClose}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>

          {/* Current Status */}
          <div className="px-5 py-3 grid grid-cols-3 gap-3 border-b border-border/40 text-center">
            <div>
              <div className="text-[10px] text-muted-foreground">
                <TerminalText label={'Current'} />
              </div>
              <div className="text-sm font-mono font-semibold">
                {formatNumber(currentPrice + priceOffset, 5)}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-muted-foreground">P&L</div>
              <div
                className={cn(
                  'text-sm font-mono font-semibold',
                  (position.unrealizedPnl || 0) >= 0 ? 'text-buy' : 'text-sell',
                )}
              >
                {(position.unrealizedPnl || 0) >= 0 ? '+' : ''}
                {formatCurrency(position.unrealizedPnl || 0)}
              </div>
            </div>
            {instrumentType === 'FOREX' && (
              <div>
                <div className="text-[10px] text-muted-foreground">
                  <TerminalText label={'Pips'} />
                </div>
                <div
                  className={cn(
                    'text-sm font-mono font-semibold',
                    pnlPerUnit >= 0 ? 'text-buy' : 'text-sell',
                  )}
                >
                  {(pnlPerUnit * 10000).toFixed(1)}
                </div>
              </div>
            )}
          </div>

          {/* Disconnected warning */}
          {!isFeedConnected && (
            <div className="mx-5 mt-3 bg-destructive/10 border border-destructive/30 rounded px-3 py-2 text-center">
              <div className="flex items-center justify-center gap-1.5 text-destructive text-xs font-semibold">
                <WifiOff className="h-3.5 w-3.5" />
                <TerminalText label={'Data Feed Disconnected'} />
              </div>
              <p className="text-[10px] text-muted-foreground mt-0.5">
                <TerminalText
                  label={'Modifications disabled until connection is restored'}
                />
              </p>
            </div>
          )}

          {/* Tabs */}
          <div className="flex border-b border-border/40">
            <ControlButton
              className={cn(
                'flex-1 py-2 text-xs font-medium',
                activeTab === 'modify'
                  ? 'text-accent border-b-2 border-accent'
                  : 'text-muted-foreground',
              )}
              onClick={() => setActiveTab('modify')}
            >
              <SlidersHorizontal className="h-3 w-3 inline mr-1" />{' '}
              <TerminalText label={'Modify TP/SL'} />
            </ControlButton>
            <ControlButton
              className={cn(
                'flex-1 py-2 text-xs font-medium',
                activeTab === 'partial'
                  ? 'text-accent border-b-2 border-accent'
                  : 'text-muted-foreground',
              )}
              onClick={() => setActiveTab('partial')}
            >
              <ArrowLeftRight className="h-3 w-3 inline mr-1" />{' '}
              <TerminalText label={'Partial Close'} />
            </ControlButton>
          </div>

          {/* Content */}
          <div className="px-5 py-4 space-y-3">
            {activeTab === 'modify' && (
              <>
                {/* Take Profit */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[10px] text-muted-foreground uppercase tracking-wider flex items-center gap-1">
                      <Target className="h-3 w-3 text-buy" />{' '}
                      <TerminalText label={'Take Profit'} />
                    </label>
                    {tpPnl !== null && (
                      <span
                        className={cn(
                          'text-[10px] font-mono',
                          tpPnl >= 0 ? 'text-buy' : 'text-sell',
                        )}
                      >
                        <TerminalText label={'Est:'} /> {tpPnl >= 0 ? '+' : ''}
                        {formatCurrency(tpPnl)}
                      </span>
                    )}
                  </div>
                  <ControlInput
                    type="number"
                    value={tp}
                    aria-label={text('Position take profit')}
                    onChange={(e) => setTp(e.target.value)}
                    placeholder={
                      position.takeProfit
                        ? orderPriceInput(position.takeProfit, priceOffset)
                        : 'Not set'
                    }
                    className="w-full text-sm font-mono"
                    step="0.00001"
                  />
                  {tp && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-[10px] h-5 mt-1 text-muted-foreground"
                      onClick={() => setTp('')}
                    >
                      <TerminalText label={'Remove TP'} />
                    </Button>
                  )}
                </div>

                {/* Stop Loss */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[10px] text-muted-foreground uppercase tracking-wider flex items-center gap-1">
                      <Shield className="h-3 w-3 text-sell" />{' '}
                      <TerminalText label={'Stop Loss'} />
                    </label>
                    {slPnl !== null && (
                      <span
                        className={cn(
                          'text-[10px] font-mono',
                          slPnl >= 0 ? 'text-buy' : 'text-sell',
                        )}
                      >
                        <TerminalText label={'Est:'} /> {slPnl >= 0 ? '+' : ''}
                        {formatCurrency(slPnl)}
                      </span>
                    )}
                  </div>
                  <ControlInput
                    type="number"
                    value={sl}
                    aria-label={text('Position stop loss')}
                    onChange={(e) => setSl(e.target.value)}
                    placeholder={
                      position.stopLoss
                        ? orderPriceInput(position.stopLoss, priceOffset)
                        : 'Not set'
                    }
                    className="w-full text-sm font-mono"
                    step="0.00001"
                  />
                  <div className="flex gap-1 mt-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-[10px] h-5 text-muted-foreground"
                      onClick={handleSetBreakeven}
                    >
                      <TerminalText label={'Breakeven ('} />
                      {formatNumber(position.entryPrice + priceOffset, 5)})
                    </Button>
                    {sl && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-[10px] h-5 text-muted-foreground"
                        onClick={() => setSl('')}
                      >
                        <TerminalText label={'Remove SL'} />
                      </Button>
                    )}
                  </div>
                </div>

                {/* Risk/Reward */}
                {riskReward !== null && (
                  <div className="bg-secondary/50 rounded-lg p-2 text-center">
                    <span className="text-[10px] text-muted-foreground">
                      <TerminalText label={'Risk:Reward'} />
                    </span>
                    <span
                      className={cn(
                        'text-sm font-mono font-semibold ml-2',
                        riskReward >= 2
                          ? 'text-buy'
                          : riskReward >= 1
                            ? 'text-foreground'
                            : 'text-sell',
                      )}
                    >
                      1:{riskReward.toFixed(2)}
                    </span>
                  </div>
                )}

                <Button
                  className="w-full"
                  onClick={handleModify}
                  disabled={saving || !isFeedConnected}
                  loading={saving}
                >
                  <TerminalText
                    label={
                      saving
                        ? 'Saving...'
                        : !isFeedConnected
                          ? 'Disconnected'
                          : 'Save Changes'
                    }
                  />
                </Button>
              </>
            )}

            {activeTab === 'partial' && (
              <>
                <div>
                  <label className="text-[10px] text-muted-foreground uppercase tracking-wider">
                    <TerminalText label={'Close Volume ('} />
                    {unitLabel})
                  </label>
                  <ControlInput
                    type="number"
                    value={partialQty}
                    onChange={(e) => setPartialQty(e.target.value)}
                    placeholder={`Max: ${position.quantity}`}
                    className="w-full mt-1 text-sm font-mono"
                    step={isFutures ? '1' : '0.01'}
                    min={isFutures ? '1' : '0.01'}
                    max={position.quantity}
                  />
                </div>

                {/* Quick partial close buttons */}
                <div className="grid grid-cols-4 gap-1">
                  {[25, 50, 75, 100].map((pct) => {
                    const rawAmt = (position.quantity * pct) / 100;
                    // For futures: snap to nearest integer, at least 1, at most position.quantity.
                    const amt = isFutures
                      ? Math.min(position.quantity, Math.max(1, Math.round(rawAmt)))
                      : rawAmt;

                    return (
                      <ControlButton
                        key={pct}
                        onClick={() =>
                          setPartialQty(isFutures ? String(amt) : amt.toFixed(2))
                        }
                        className={cn(
                          'text-[10px] py-1.5 rounded border border-border transition-colors',
                          parseFloat(partialQty) === amt
                            ? 'bg-accent/15 text-accent border-accent/30'
                            : 'hover:bg-secondary',
                        )}
                      >
                        {pct}%
                        <div className="text-[9px] text-muted-foreground">
                          {isFutures ? amt : amt.toFixed(2)}
                        </div>
                      </ControlButton>
                    );
                  })}
                </div>

                <Button
                  variant="destructive"
                  className="w-full"
                  onClick={handlePartialClose}
                  disabled={saving || !partialQty || !isFeedConnected}
                  loading={saving}
                >
                  {saving
                    ? 'Closing...'
                    : !isFeedConnected
                      ? 'Disconnected'
                      : `Close ${partialQty || '?'} ${unitLabel}`}
                </Button>
              </>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

// ── Order Confirmation Dialog (#7) ──────────────────────────
