// ZoneTrading Pine runtime: the strategy namespace over the broker emulator
// (independent implementation from the Pine Script reference).
import type { Broker, ClosedTrade, Direction, OpenTrade } from '../broker.ts';
import { fn, type Builtin, type BuiltinTable, type CallContext } from '../core.ts';
import { isNa, NA, num, str, truthy, type PineValue } from '../values.ts';

const ORDER_PARAMS =
  'id, direction, qty, limit, stop, oca_name, oca_type, comment, alert_message, disable_alert, when';

function direction(value: PineValue | undefined): Direction {
  return value === 'short' || value === false ? -1 : 1;
}

const text = (value: PineValue | undefined) =>
  typeof value === 'string'
    ? value
    : value === undefined || isNa(value)
      ? ''
      : str(value);

/** Orders are emulated for the chart's own strategy only; `when=false` skips the call. */
function brokerCall(
  params: string,
  call: (
    broker: Broker,
    named: Record<string, PineValue | undefined>,
    ctx: CallContext,
  ) => void,
): Builtin {
  const names = params.split(',').map((item) => item.trim());

  return fn(params, (ctx, args) => {
    const broker = ctx.rt.strategy;
    const named: Record<string, PineValue | undefined> = {};
    names.forEach((name, index) => {
      named[name] = args[index];
    });
    if (!broker || (named.when !== undefined && !truthy(named.when))) {
      return null;
    }
    call(broker, named, ctx);

    return null;
  });
}

function orderCall(kind: 'entry' | 'order'): Builtin {
  return brokerCall(ORDER_PARAMS, (broker, named) => {
    const qty = num(named.qty);
    broker.place({
      id: text(named.id),
      kind,
      dir: direction(named.direction),
      qty: Number.isNaN(qty) ? broker.defaultQty() : qty,
      qtyPercent: NA,
      limit: num(named.limit),
      stop: num(named.stop),
      comment: text(named.comment),
    });
  });
}

function closeCall(all: boolean): Builtin {
  const params = all
    ? 'comment, alert_message, immediately, disable_alert, when'
    : 'id, comment, qty, qty_percent, alert_message, immediately, disable_alert, when';

  return brokerCall(params, (broker, named) => {
    const id = all ? null : text(named.id);
    const qty = num(named.qty);
    const qtyPercent = num(named.qty_percent);
    if (truthy(named.immediately ?? false)) {
      broker.closeNow(
        id,
        Number.isNaN(qty) ? null : qty,
        qtyPercent,
        text(named.comment),
      );

      return;
    }
    const size = broker.positionSize;
    if (!size) {
      return;
    }
    broker.place({
      id: id ?? '',
      kind: 'close',
      dir: size > 0 ? -1 : 1,
      qty: Number.isNaN(qty) ? null : qty,
      qtyPercent,
      limit: NA,
      stop: NA,
      comment: text(named.comment),
    });
  });
}

const exitCall = brokerCall(
  'id, from_entry, qty, qty_percent, profit, limit, loss, stop, trail_price, trail_points, trail_offset, oca_name, comment, comment_profit, comment_loss, comment_trailing, alert_message, alert_profit, alert_loss, alert_trailing, disable_alert, when',
  (broker, named) => {
    broker.exit({
      id: text(named.id),
      from: text(named.from_entry),
      qty: num(named.qty),
      qtyPercent: num(named.qty_percent),
      profit: num(named.profit),
      limit: num(named.limit),
      loss: num(named.loss),
      stop: num(named.stop),
      trailPrice: num(named.trail_price),
      trailPoints: num(named.trail_points),
      trailOffset: num(named.trail_offset),
      comment: text(named.comment),
      commentProfit: text(named.comment_profit),
      commentLoss: text(named.comment_loss),
      commentTrailing: text(named.comment_trailing),
    });
  },
);

const noop = (params = ''): Builtin => fn(params, () => null);

type TradeField<T> = (trade: T, broker: Broker) => PineValue;

/** strategy.closedtrades.* / strategy.opentrades.* accessors by trade number. */
function tradeAccessors<T>(
  prefix: string,
  list: (broker: Broker) => readonly T[],
  fields: Record<string, TradeField<T>>,
): BuiltinTable {
  const table: BuiltinTable = {};
  for (const [name, read] of Object.entries(fields)) {
    table[`${prefix}.${name}`] = fn('trade_num', (ctx, [index]) => {
      const broker = ctx.rt.strategy;
      const trades = broker ? list(broker) : [];
      const at = num(index);
      const trade = Number.isInteger(at) && at >= 0 ? trades[at] : undefined;
      if (!broker || trade === undefined) {
        return name.endsWith('_id') || name.endsWith('_comment') ? null : NA;
      }

      return read(trade, broker);
    });
  }

  return table;
}

const percentOf = (value: number, base: number) => (base ? (value / base) * 100 : NA);

const closedFields: Record<string, TradeField<ClosedTrade>> = {
  entry_price: (trade) => trade.entryPrice,
  exit_price: (trade) => trade.exitPrice,
  entry_bar_index: (trade) => trade.entryBar,
  exit_bar_index: (trade) => trade.exitBar,
  entry_time: (trade) => trade.entryTime,
  exit_time: (trade) => trade.exitTime,
  entry_id: (trade) => trade.entryId,
  exit_id: (trade) => trade.exitId,
  entry_comment: (trade) => trade.comment,
  exit_comment: (trade) => trade.exitComment,
  size: (trade) => trade.dir * trade.qty,
  profit: (trade) => trade.profit,
  profit_percent: (trade) => percentOf(trade.profit, trade.entryPrice * trade.qty),
  commission: (trade) => trade.commission,
  max_runup: (trade) => trade.maxRunup,
  max_runup_percent: (trade) => percentOf(trade.maxRunup, trade.entryPrice * trade.qty),
  max_drawdown: (trade) => trade.maxDrawdown,
  max_drawdown_percent: (trade) =>
    percentOf(trade.maxDrawdown, trade.entryPrice * trade.qty),
};

const openFields: Record<string, TradeField<OpenTrade>> = {
  entry_price: (trade) => trade.price,
  entry_bar_index: (trade) => trade.bar,
  entry_time: (trade) => trade.time,
  entry_id: (trade) => trade.entryId,
  entry_comment: (trade) => trade.comment,
  size: (trade) => trade.dir * trade.qty,
  profit: (trade, broker) =>
    broker.tradeProfit(trade, closeOf(broker)) - trade.commission,
  profit_percent: (trade, broker) =>
    percentOf(
      broker.tradeProfit(trade, closeOf(broker)) - trade.commission,
      trade.price * trade.qty,
    ),
  commission: (trade) => trade.commission,
  max_runup: (trade) => trade.maxRunup,
  max_runup_percent: (trade) => percentOf(trade.maxRunup, trade.price * trade.qty),
  max_drawdown: (trade) => trade.maxDrawdown,
  max_drawdown_percent: (trade) => percentOf(trade.maxDrawdown, trade.price * trade.qty),
};

function closeOf(broker: Broker): number {
  return broker.openProfitPrice();
}

export const strategyLibrary: BuiltinTable = {
  'strategy.entry': orderCall('entry'),
  'strategy.order': orderCall('order'),
  'strategy.exit': exitCall,
  'strategy.close': closeCall(false),
  'strategy.close_all': closeCall(true),
  'strategy.cancel': brokerCall('id, when', (broker, named) =>
    broker.cancel(text(named.id)),
  ),
  'strategy.cancel_all': brokerCall('when', (broker) => broker.cancel(null)),
  'strategy.risk.allow_entry_in': brokerCall('value', (broker, named) =>
    broker.allowEntryIn(text(named.value)),
  ),
  'strategy.risk.max_drawdown': noop('value, type, alert_message'),
  'strategy.risk.max_intraday_loss': noop('value, type, alert_message'),
  'strategy.risk.max_cons_loss_days': noop('count, alert_message'),
  'strategy.risk.max_intraday_filled_orders': noop('count, alert_message'),
  'strategy.risk.max_position_size': noop('contracts'),
  'strategy.convert_to_account': fn('value', (_c, [value]) => num(value)),
  'strategy.convert_to_symbol': fn('value', (_c, [value]) => num(value)),
  'strategy.default_entry_qty': fn(
    'fill_price',
    (ctx) => ctx.rt.strategy?.defaultQty() ?? NA,
  ),
  ...tradeAccessors('strategy.closedtrades', (broker) => broker.closed, closedFields),
  ...tradeAccessors('strategy.opentrades', (broker) => broker.open, openFields),
};

/** Named constants of the strategy namespace. */
export const strategyConstants: Record<string, PineValue> = {
  'strategy.long': 'long',
  'strategy.short': 'short',
  'strategy.direction.long': 'long',
  'strategy.direction.short': 'short',
  'strategy.direction.all': 'all',
  'strategy.cash': 'cash',
  'strategy.fixed': 'fixed',
  'strategy.percent_of_equity': 'percent_of_equity',
  'strategy.commission.percent': 'percent',
  'strategy.commission.cash_per_contract': 'cash_per_contract',
  'strategy.commission.cash_per_order': 'cash_per_order',
  'strategy.oca.none': 'none',
  'strategy.oca.cancel': 'cancel',
  'strategy.oca.reduce': 'reduce',
  'strategy.closedtrades.first_index': 0,
};

const sum = (trades: readonly ClosedTrade[], keep: (trade: ClosedTrade) => boolean) =>
  trades.filter(keep).reduce((total, trade) => total + trade.profit, 0);

/** Broker state read through strategy.* variables (flat values without a broker). */
export function strategyVariable(
  broker: Broker | null,
  name: string,
): PineValue | undefined {
  if (name in strategyConstants) {
    return strategyConstants[name];
  }
  if (!broker) {
    return FLAT[name];
  }
  const capital = broker.options.initialCapital;
  const closed = broker.closed;
  const wins = closed.filter((trade) => trade.profit > 0);
  const losses = closed.filter((trade) => trade.profit < 0);
  switch (name) {
    case 'strategy.position_size':
      return broker.positionSize;
    case 'strategy.position_avg_price':
      return broker.positionAvgPrice;
    case 'strategy.position_entry_name':
      return broker.positionEntryName;
    case 'strategy.opentrades':
      return broker.open.length;
    case 'strategy.closedtrades':
      return closed.length;
    case 'strategy.wintrades':
      return wins.length;
    case 'strategy.losstrades':
      return losses.length;
    case 'strategy.eventrades':
      return closed.length - wins.length - losses.length;
    case 'strategy.netprofit':
      return broker.netProfit;
    case 'strategy.netprofit_percent':
      return percentOf(broker.netProfit, capital);
    case 'strategy.grossprofit':
      return broker.grossProfit;
    case 'strategy.grossprofit_percent':
      return percentOf(broker.grossProfit, capital);
    case 'strategy.grossloss':
      return broker.grossLoss;
    case 'strategy.grossloss_percent':
      return percentOf(broker.grossLoss, capital);
    case 'strategy.openprofit':
      return broker.openProfit();
    case 'strategy.openprofit_percent':
      return percentOf(broker.openProfit(), capital);
    case 'strategy.equity':
      return broker.equity;
    case 'strategy.initial_capital':
      return capital;
    case 'strategy.max_drawdown':
      return broker.maxDrawdown;
    case 'strategy.max_drawdown_percent':
      return percentOf(broker.maxDrawdown, capital);
    case 'strategy.max_runup':
      return broker.maxRunup;
    case 'strategy.max_runup_percent':
      return percentOf(broker.maxRunup, capital);
    case 'strategy.max_contracts_held_all':
      return broker.maxContracts.all;
    case 'strategy.max_contracts_held_long':
      return broker.maxContracts.long;
    case 'strategy.max_contracts_held_short':
      return broker.maxContracts.short;
    case 'strategy.avg_trade':
      return closed.length ? broker.netProfit / closed.length : NA;
    case 'strategy.avg_trade_percent':
      return closed.length ? percentOf(broker.netProfit / closed.length, capital) : NA;
    case 'strategy.avg_winning_trade':
      return wins.length ? sum(wins, () => true) / wins.length : NA;
    case 'strategy.avg_losing_trade':
      return losses.length ? -sum(losses, () => true) / losses.length : NA;
    case 'strategy.account_currency':
      return 'USD';
    case 'strategy.margin_liquidation_price':
      return NA;
    default:
      return undefined;
  }
}

const FLAT: Record<string, PineValue> = {
  'strategy.position_size': 0,
  'strategy.position_avg_price': NA,
  'strategy.position_entry_name': '',
  'strategy.opentrades': 0,
  'strategy.closedtrades': 0,
  'strategy.wintrades': 0,
  'strategy.losstrades': 0,
  'strategy.eventrades': 0,
  'strategy.netprofit': 0,
  'strategy.grossprofit': 0,
  'strategy.grossloss': 0,
  'strategy.openprofit': 0,
  'strategy.equity': NA,
  'strategy.initial_capital': NA,
  'strategy.max_drawdown': 0,
  'strategy.max_runup': 0,
  'strategy.account_currency': 'USD',
};

/** Every strategy.* variable name, for name resolution. */
export const STRATEGY_VARIABLES = new Set([
  ...Object.keys(strategyConstants),
  ...Object.keys(FLAT),
  'strategy.netprofit_percent',
  'strategy.grossprofit_percent',
  'strategy.grossloss_percent',
  'strategy.openprofit_percent',
  'strategy.max_drawdown_percent',
  'strategy.max_runup_percent',
  'strategy.max_contracts_held_all',
  'strategy.max_contracts_held_long',
  'strategy.max_contracts_held_short',
  'strategy.avg_trade',
  'strategy.avg_trade_percent',
  'strategy.avg_winning_trade',
  'strategy.avg_losing_trade',
  'strategy.margin_liquidation_price',
]);
