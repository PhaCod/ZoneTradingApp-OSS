import { replayPositionPnl } from '../../../services/replayBroker.ts';
import { projectedTradePnl, remainingTargetLots } from '../tradeTargets.ts';
import type { Level, OverlayBook } from './types.ts';

interface Options {
  book: OverlayBook | undefined;
  symbol: string;
  money: (value: number) => string;
  colors:
    | {
        positionLong: string;
        positionShort: string;
        orderLine: string;
        tpLine: string;
        slLine: string;
      }
    | undefined;
}

export function buildReplayLevels({ book, symbol, money, colors }: Options): Level[] {
  const levels: Level[] = [];
  for (const p of book?.positions ?? []) {
    if (p.symbol !== symbol) {
      continue;
    }
    const pnl = replayPositionPnl(p, book?.quotes[symbol]);
    levels.push({
      key: `${p.id}:entry`,
      id: p.id,
      price: p.entryPrice,
      field: 'entry',
      title: `${p.side} ${p.quantity} · ${money(pnl)}`,
      color:
        p.side === 'BUY'
          ? (colors?.positionLong ?? '#089981')
          : (colors?.positionShort ?? '#f23645'),
      instrument: p.instrument,
      pending: false,
      side: p.side,
      entryPrice: p.entryPrice,
    });
    if (p.breakEvenTrigger != null) {
      levels.push({
        key: `${p.id}:breakEvenTrigger`,
        id: p.id,
        price: p.breakEvenTrigger,
        field: 'breakEvenTrigger',
        title: `BE target · ${p.breakEvenTrigger}`,
        color: '#8b5cf6',
        instrument: p.instrument,
        pending: false,
        side: p.side,
        entryPrice: p.entryPrice,
      });
    }
    for (const field of ['stopLoss', 'takeProfit'] as const) {
      if (p[field] != null) {
        const pnlAt = projectedTradePnl(
          p,
          p[field]!,
          field === 'takeProfit' ? remainingTargetLots(p) : p.quantity,
        );
        levels.push({
          key: `${p.id}:${field}`,
          id: p.id,
          price: p[field]!,
          field,
          title: `${field === 'stopLoss' ? 'SL' : 'TP'} · ${money(pnlAt)}`,
          color:
            field === 'stopLoss'
              ? (colors?.slLine ?? '#f23645')
              : (colors?.tpLine ?? '#089981'),
          instrument: p.instrument,
          pending: false,
          side: p.side,
          entryPrice: p.entryPrice,
        });
      }
    }
  }
  for (const order of book?.orders ?? []) {
    if (order.symbol !== symbol) {
      continue;
    }
    if (order.breakEvenTrigger != null) {
      levels.push({
        key: `${order.id}:breakEvenTrigger`,
        id: order.id,
        price: order.breakEvenTrigger,
        field: 'breakEvenTrigger',
        title: `BE target · ${order.breakEvenTrigger}`,
        color: '#8b5cf6',
        instrument: order.instrument,
        pending: true,
        side: order.side,
        entryPrice: order.price!,
      });
    }
    for (const field of ['price', 'stopLoss', 'takeProfit'] as const) {
      if (order[field] != null) {
        levels.push({
          key: `${order.id}:${field}`,
          id: order.id,
          price: order[field]!,
          field,
          title:
            field === 'price'
              ? `${order.side} ${order.kind} · ${order.quantity}`
              : `${field === 'stopLoss' ? 'SL' : 'TP'} · ${money(projectedTradePnl(order, order[field]!, field === 'takeProfit' ? remainingTargetLots(order) : order.quantity))}`,
          color:
            field === 'price'
              ? (colors?.orderLine ?? '#3b82f6')
              : field === 'stopLoss'
                ? (colors?.slLine ?? '#f23645')
                : (colors?.tpLine ?? '#089981'),
          instrument: order.instrument,
          pending: true,
          side: order.side,
          entryPrice: order.price!,
        });
      }
    }
  }
  for (const item of [...(book?.positions ?? []), ...(book?.orders ?? [])]) {
    if (item.symbol !== symbol) {
      continue;
    }
    for (const [i, target] of (item.partialTakeProfits ?? []).entries()) {
      if ('status' in target && target.status !== 'active') {
        continue;
      }
      levels.push({
        key: `${item.id}:partial:${target.id}`,
        id: item.id,
        price: target.price,
        field: 'takeProfit',
        partialId: target.id,
        title: `TP${i + 1} · ${money(projectedTradePnl(item, target.price, target.quantity))}`,
        color: colors?.tpLine ?? '#089981',
        instrument: item.instrument,
        pending: !('entryPrice' in item),
        side: item.side,
        entryPrice: 'entryPrice' in item ? Number(item.entryPrice) : item.price!,
      });
    }
  }

  return levels;
}
