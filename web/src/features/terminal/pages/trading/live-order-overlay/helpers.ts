import { useLiveTradingStore, type LivePosition } from '../../../services/liveTrading.ts';
import { orderGroupFromComment } from '../../../services/orderPlanning.ts';
import type { ReplayOrder, ReplayPosition } from '../../../services/replayBroker.ts';
import { useTradingStore } from '../../../services/store/store.tsx';
import type { OverlayBook } from '../replay-order-overlay/types.ts';
import { replayInstrument } from '../replay-order-ticket/helpers.ts';
import {
  matchesMarketSymbol,
  matchesTradingSymbol,
} from '../../../../market-data/source.ts';

const groupOf = (position: LivePosition) =>
  position.group ?? orderGroupFromComment(position.comment);

export function liveOverlayBook(symbol: string, mappedSymbol?: string): OverlayBook {
  const live = useLiveTradingStore.getState();
  const trading = useTradingStore.getState();
  const info = trading.symbols.find((info) => matchesMarketSymbol(info, symbol));
  const instrument = replayInstrument(info, symbol);
  const tick = trading.ticks[symbol];
  const quotes = tick
    ? {
        [symbol]: {
          symbol,
          bid: tick.bid,
          ask: tick.ask,
          timeMs: tick.timestamp,
          sequence: 0,
          last: 0,
          volume: 0,
        },
      }
    : {};
  if (!instrument) {
    return { positions: [], orders: [], quotes };
  }
  const positions: ReplayPosition[] = live.positions
    .filter((p) =>
      matchesTradingSymbol(p.symbolName, symbol, live.account?.instanceId, mappedSymbol),
    )
    .map((p) => ({
      id: p.id,
      symbol,
      side: p.side === 'LONG' ? 'BUY' : 'SELL',
      kind: 'MARKET',
      quantity: p.quantity,
      stopLoss: p.stopLoss,
      takeProfit: p.takeProfit,
      breakEvenTrigger: p.breakEvenTrigger,
      partialTakeProfits: p.partialTakeProfits?.filter(
        (target) => !target.status || target.status === 'active',
      ),
      instrument,
      createdAt: Date.parse(p.openedAt),
      openedAt: Date.parse(p.openedAt),
      entryPrice: p.entryPrice,
      entryBid: p.entryPrice,
      entryAsk: p.entryPrice,
      entryFee: Math.max(0, -(p.commission ?? 0)),
      ...(p.swap ? { swap: p.swap } : {}),
      ...(groupOf(p) ? { group: groupOf(p) } : {}),
    }));
  const orders: ReplayOrder[] = live.orders
    .filter((order) =>
      matchesTradingSymbol(
        order.symbolName,
        symbol,
        live.account?.instanceId,
        mappedSymbol,
      ),
    )
    .map((order) => ({
      id: order.id,
      symbol,
      side: order.side,
      kind: order.type,
      quantity: order.quantity,
      price: order.price ?? order.stopPrice ?? undefined,
      stopLoss: order.stopLoss,
      takeProfit: order.takeProfit,
      breakEvenTrigger: order.breakEvenTrigger,
      partialTakeProfits: order.partialTakeProfits,
      instrument,
      createdAt: Date.parse(order.createdAt),
      ...(orderGroupFromComment(order.comment)
        ? { group: orderGroupFromComment(order.comment) }
        : {}),
    }));

  return { positions, orders, quotes };
}
