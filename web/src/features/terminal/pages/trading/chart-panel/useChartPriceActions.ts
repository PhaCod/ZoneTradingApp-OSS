import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { isTradableSymbol } from '../../../../market-data/source.ts';
import { notifyTelegramAlert } from '../../../../telegram-alerts/telegram.ts';
import type { useTerminalText } from '../../../i18n/useTerminalText.ts';
import {
  detectCrossings,
  playAlertBeep,
} from '../../../lib/chart-plugins/drawing-tools/line-alerts.ts';
import { createUuid } from '../../../lib/createUuid.ts';
import { useReplayTradingStore } from '../../../services/replayTradingStore.ts';
import type { Symbol } from '../../../services/schemas.ts';
import { toast } from '../../../services/toast.ts';
import type { ChartQuickOrder } from '../chart-context-menu/ChartContextMenu.tsx';
import { placeQuickOrder, quickOrderTicket } from '../chart-quick-order/quickOrder.ts';
import type { DrawingLine } from '../constants.ts';

type Translate = ReturnType<typeof useTerminalText>;
type Quote = { bid: number; ask: number; timestamp: number };

interface PriceContext {
  symbol: string;
  pipDigits: number;
  /** Display offset added to broker prices. */
  priceOffset: number;
  translate: Translate;
}

/**
 * Price actions of the chart menus (right-click and price-scale "+"): copy a
 * price, add an alert line and build the quick-order items. Orders are only
 * handed to the right panel's ticket (its lots, one-click and route checks).
 */
export function useChartPriceActions({
  symbol,
  symbolInfo,
  timeframe,
  pipDigits,
  priceOffset,
  tick,
  isReplaying,
  onAddDrawing,
  translate,
}: PriceContext & {
  symbolInfo?: Symbol;
  timeframe: string;
  tick?: Quote;
  isReplaying: boolean;
  onAddDrawing: (drawing: DrawingLine) => void;
}) {
  const copyPrice = useCallback(
    (price: number) => {
      const text = (price + priceOffset).toFixed(pipDigits);
      void navigator.clipboard
        ?.writeText(text)
        .then(() => toast.success(translate('Copied'), text))
        .catch(() =>
          toast.error(translate('Copy failed'), translate('Clipboard unavailable')),
        );
    },
    [pipDigits, priceOffset, translate],
  );

  const addAlert = useCallback(
    (price: number) => {
      const rounded = parseFloat(price.toFixed(pipDigits));
      onAddDrawing({
        id: createUuid(),
        type: 'horizontal',
        price: rounded,
        color: '#f0b90b',
        alertEnabled: true,
        createdTf: timeframe,
      });
      toast.info(
        translate('Alert set'),
        `${symbol} ${translate('at')} ${(rounded + priceOffset).toFixed(pipDigits)}`,
      );
    },
    [onAddDrawing, pipDigits, timeframe, symbol, priceOffset, translate],
  );

  const replayQuote = useReplayTradingStore((s) =>
    isReplaying
      ? s.sessions.find((session) => session.id === s.activeId)?.book.quotes[symbol]
      : undefined,
  );

  /** Read when a menu opens, so it reflects the ticket's current settings. */
  const quickOrderMenu = (): ChartQuickOrder | undefined => {
    const quote = isReplaying ? replayQuote : tick;
    if (
      !quote ||
      !(quote.bid > 0) ||
      !(quote.ask > 0) ||
      (!isReplaying && !isTradableSymbol(symbolInfo ?? symbol))
    ) {
      return undefined;
    }
    const settings = quickOrderTicket(symbol)?.settings();

    return {
      bid: quote.bid,
      ask: quote.ask,
      lots: settings?.quantity ?? null,
      oneClick: settings?.oneClick ?? false,
      onPlace: (side, kind, price) => {
        placeQuickOrder({ symbol, side, kind, price }).catch((error: unknown) => {
          const message = error instanceof Error ? error.message : 'Order failed';
          if (message !== 'Order cancelled.') {
            toast.error(translate('Order failed'), translate(message));
          }
        });
      },
    };
  };

  return { copyPrice, addAlert, quickOrderMenu };
}

/**
 * Line-cross price alerts (client-side, in-session): a toast, a beep and the
 * optional Telegram message when the bid crosses an alert-enabled horizontal
 * line or trendline. Drawings come from a ref so this runs only on ticks.
 */
export function usePriceLineAlerts({
  tick,
  drawingsRef,
  pausedRef,
  symbol,
  pipDigits,
  priceOffset,
  translate,
}: PriceContext & {
  tick?: Quote;
  drawingsRef: RefObject<readonly DrawingLine[]>;
  /** True while an analysis is being edited: alerts stay quiet. */
  pausedRef: RefObject<boolean>;
}) {
  const lastBid = useRef<number | null>(null);
  const firedAt = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    if (!tick || pausedRef.current) {
      return;
    }
    const bid = tick.bid;
    const previous = lastBid.current;
    lastBid.current = bid;
    if (previous === null) {
      return;
    }
    const crossed = detectCrossings(
      drawingsRef.current,
      previous,
      bid,
      Math.floor(tick.timestamp / 1000),
      firedAt.current,
    );
    const shown = (bid + priceOffset).toFixed(pipDigits);
    for (const drawing of crossed) {
      const message =
        drawing.alertMessage ??
        translate('{symbol} crossed your {tool} @ {price}')
          .replace('{symbol}', symbol)
          .replace('{tool}', translate(drawing.type))
          .replace('{price}', shown);
      toast.info(translate('Price alert'), message);
      playAlertBeep();
      notifyTelegramAlert(`🔔 ${symbol} @ ${shown}\n${message}`);
    }
  }, [tick, symbol, pipDigits, priceOffset, translate, drawingsRef, pausedRef]);
}
