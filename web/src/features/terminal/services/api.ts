import { coreApi } from './api/core.ts';
import type { LiveSnapshot } from './liveTrading.ts';
import { sendLiveTrade, useLiveTradingStore } from './liveTrading.ts';
import type { ClosedPosition, PlaceOrderInput } from './schemas.ts';
import { tradingRequest } from './tradingSession.ts';

export { API_BASE, ApiError } from './api/request.ts';

/** Explicit dispatch keeps unsupported endpoints from silently succeeding. */
export const api = {
  ...coreApi,
  async placeOrder(input: PlaceOrderInput) {
    if (!useLiveTradingStore.getState().account) {
      throw new Error('Trading account is still loading.');
    }
    if (input.type === 'STOP_LIMIT') {
      return Promise.reject(new Error('Place stop-limit orders in MT5.'));
    }

    return sendLiveTrade({
      action: 'place',
      symbol: input.symbol,
      side: input.side,
      kind: input.type,
      quantity: input.quantity,
      price: input.type === 'STOP' ? input.stopPrice : input.price,
      stopLoss: input.stopLoss,
      takeProfit: input.takeProfit,
    });
  },
  modifyPosition(
    id: string,
    changes: { stopLoss?: number | null; takeProfit?: number | null },
  ) {
    return sendLiveTrade({ action: 'modify-position', ticket: Number(id), ...changes });
  },
  async closePosition(id: string, quantity?: number) {
    return sendLiveTrade({ action: 'close', ticket: Number(id), quantity });
  },
  async cancelOrder(id: string) {
    return sendLiveTrade({ action: 'cancel', ticket: Number(id) });
  },
  modifyOrder(
    id: string,
    changes: {
      price?: number;
      stopPrice?: number;
      stopLoss?: number | null;
      takeProfit?: number | null;
    },
  ) {
    return sendLiveTrade({
      action: 'modify-order',
      ticket: Number(id),
      ...changes,
      price: changes.price ?? changes.stopPrice,
    });
  },
  async closeAllPositions(_accountId?: string) {
    const state = useLiveTradingStore.getState();
    if (!state.account) {
      throw new Error('Trading account is still loading.');
    }
    const expected = state.account;
    for (const position of state.positions) {
      await sendLiveTrade({ action: 'close', ticket: Number(position.id) }, expected);
    }

    return { success: true };
  },
  async cancelAllOrders() {
    const { account, orders } = useLiveTradingStore.getState();
    if (!account) {
      throw new Error('Trading account is still loading.');
    }
    for (const order of orders) {
      await sendLiveTrade({ action: 'cancel', ticket: Number(order.id) }, account);
    }

    return { success: true };
  },
  async getPositions(_accountId?: string) {
    return (await tradingRequest<LiveSnapshot>('/state')).positions;
  },
  async getOrders(_accountId?: string, _status?: string) {
    return (await tradingRequest<LiveSnapshot>('/state')).orders;
  },
  async getOpenPositionCount() {
    return (await api.getPositions()).length;
  },
  async getClosedPositions(_accountId?: string, page = 1) {
    const positions = await tradingRequest<ClosedPosition[]>('/history');

    return {
      data: positions.slice((page - 1) * 50, page * 50),
      total: positions.length,
      page,
      pageSize: 50,
      totalPages: Math.ceil(positions.length / 50),
    };
  },
  async getClosedPositionsSummary() {
    const history = await tradingRequest<ClosedPosition[]>('/history');

    return {
      realizedPnl: history.reduce((sum, position) => sum + position.realizedPnl, 0),
      trades: history.length,
      wins: history.filter((position) => position.realizedPnl > 0).length,
      losses: history.filter((position) => position.realizedPnl < 0).length,
    };
  },
};
