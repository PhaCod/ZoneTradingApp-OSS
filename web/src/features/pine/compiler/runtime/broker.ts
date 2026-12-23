// ZoneTrading Pine runtime: strategy broker emulator (independent implementation from
// the Pine Script reference's description of the broker emulator).
//
// Orders placed on a bar are filled from the next bar onward. Inside a bar, the price
// moves open → nearest extreme → other extreme → close. Market orders fill at the next
// open, or at the bar's close with process_orders_on_close. Limit and stop orders fill
// at their price, or at the open when it gaps through them.
import type { Bars } from './core.ts';
import type { JsonObject } from '../../../../shared/types/json.ts';

export type Direction = 1 | -1;

export interface BrokerOptions {
  initialCapital: number;
  qtyType: string;
  qtyValue: number;
  pyramiding: number;
  commissionType: string;
  commissionValue: number;
  slippage: number;
  processOnClose: boolean;
  closeEntriesRule: string;
  mintick: number;
  pointValue: number;
}

interface PendingOrder {
  id: string;
  kind: 'entry' | 'order' | 'close';
  dir: Direction;
  /** Contracts; null = the whole matching position (close orders). */
  qty: number | null;
  qtyPercent: number;
  limit: number;
  stop: number;
  comment: string;
  /** Bar the order was placed on; market orders fill from the next bar. */
  bar: number;
  sequence: number;
}

export interface ExitSpec {
  id: string;
  from: string;
  qty: number;
  qtyPercent: number;
  profit: number;
  limit: number;
  loss: number;
  stop: number;
  trailPrice: number;
  trailPoints: number;
  trailOffset: number;
  comment: string;
  commentProfit: string;
  commentLoss: string;
  commentTrailing: string;
}

interface ExitOrder extends ExitSpec {
  sequence: number;
  /** Trades this exit has protected; it ends when all of them have closed. */
  attached: Set<OpenTrade>;
  done: Set<OpenTrade>;
}

export interface OpenTrade {
  entryId: string;
  dir: Direction;
  qty: number;
  price: number;
  bar: number;
  time: number;
  comment: string;
  order: number;
  commission: number;
  maxRunup: number;
  maxDrawdown: number;
  /** Trailing stop extreme after activation (NaN = not active). */
  trail: number;
}

export interface ClosedTrade {
  entryId: string;
  exitId: string;
  dir: Direction;
  qty: number;
  entryPrice: number;
  exitPrice: number;
  entryBar: number;
  exitBar: number;
  entryTime: number;
  exitTime: number;
  comment: string;
  exitComment: string;
  profit: number;
  commission: number;
  maxRunup: number;
  maxDrawdown: number;
  eo: number;
  xo: number;
}

interface Trigger {
  at: number;
  price: number;
  sequence: number;
  run: (price: number) => void;
}

const EPSILON = 1e-10;
const MAX_FILLS_PER_BAR = 200;

export class Broker {
  readonly options: BrokerOptions;
  private readonly bars: Bars;
  private pending: PendingOrder[] = [];
  private exits = new Map<string, ExitOrder>();
  readonly open: OpenTrade[] = [];
  readonly closed: ClosedTrade[] = [];
  private sequence = 0;
  private orderNumber = 0;
  private allowed: 'all' | 'long' | 'short' = 'all';
  netProfit = 0;
  grossProfit = 0;
  grossLoss = 0;
  maxDrawdown = 0;
  maxRunup = 0;
  private peakEquity: number;
  private troughEquity: number;
  maxContracts = { all: 0, long: 0, short: 0 };
  /** Bar currently executing; fills happen relative to it. */
  bar = 0;

  constructor(bars: Bars, options: BrokerOptions) {
    this.bars = bars;
    this.options = options;
    this.peakEquity = options.initialCapital;
    this.troughEquity = options.initialCapital;
  }

  // ---------- position state ----------

  get positionSize(): number {
    return this.open.reduce((sum, trade) => sum + trade.dir * trade.qty, 0);
  }

  get positionAvgPrice(): number {
    const qty = this.open.reduce((sum, trade) => sum + trade.qty, 0);

    return qty > 0
      ? this.open.reduce((sum, trade) => sum + trade.price * trade.qty, 0) / qty
      : Number.NaN;
  }

  get positionEntryName(): string {
    return this.open[0]?.entryId ?? '';
  }

  private direction(): Direction | 0 {
    const size = this.positionSize;

    return size > EPSILON ? 1 : size < -EPSILON ? -1 : 0;
  }

  tradeProfit(trade: OpenTrade, price: number): number {
    return trade.dir * (price - trade.price) * trade.qty * this.options.pointValue;
  }

  /** Price open trades are valued at: the current bar's close. */
  openProfitPrice(): number {
    return this.bars.c[this.bar]!;
  }

  openProfit(price = this.bars.c[this.bar]!): number {
    return this.open.reduce(
      (sum, trade) => sum + this.tradeProfit(trade, price) - trade.commission,
      0,
    );
  }

  get equity(): number {
    return this.options.initialCapital + this.netProfit + this.openProfit();
  }

  /** Default order size at the current close, from the declaration's qty settings. */
  defaultQty(): number {
    const { qtyType, qtyValue, pointValue } = this.options;
    const price = this.bars.c[this.bar]! * pointValue;
    if (qtyType === 'cash') {
      return price > 0 ? qtyValue / price : 0;
    }
    if (qtyType === 'percent_of_equity') {
      return price > 0 ? (this.equity * qtyValue) / 100 / price : 0;
    }

    return qtyValue;
  }

  allowEntryIn(direction: string) {
    this.allowed = direction === 'long' || direction === 'short' ? direction : 'all';
  }

  // ---------- order placement (from script calls) ----------

  place(order: Omit<PendingOrder, 'bar' | 'sequence'>) {
    // An order with the same id replaces the unfilled one.
    this.pending = this.pending.filter(
      (item) => !(item.id === order.id && item.kind === order.kind),
    );
    this.pending.push({ ...order, bar: this.bar, sequence: this.sequence++ });
  }

  /** strategy.close(immediately = true) and close_all: fill at the current close. */
  closeNow(id: string | null, qty: number | null, qtyPercent: number, comment: string) {
    this.closeTrades(
      id,
      qty,
      qtyPercent,
      this.bars.c[this.bar]!,
      id ?? 'Close position order',
      comment,
      this.nextOrder(),
    );
  }

  exit(spec: ExitSpec) {
    const existing = this.exits.get(spec.id);
    if (existing) {
      Object.assign(existing, spec);

      return;
    }
    this.exits.set(spec.id, {
      ...spec,
      sequence: this.sequence++,
      attached: new Set(),
      done: new Set(),
    });
  }

  cancel(id: string | null) {
    this.pending = this.pending.filter((order) => id !== null && order.id !== id);
    if (id === null) {
      this.exits.clear();
    } else {
      this.exits.delete(id);
    }
  }

  // ---------- bar processing ----------

  /** Fills orders placed on earlier bars along this bar's intrabar path. */
  beforeBar(bar: number) {
    this.bar = bar;
    if (bar === 0) {
      return;
    }
    const open = this.bars.o[bar]!;
    const high = this.bars.h[bar]!;
    const low = this.bars.l[bar]!;
    const close = this.bars.c[bar]!;
    const path =
      Math.abs(high - open) <= Math.abs(open - low)
        ? [open, high, low, close]
        : [open, low, high, close];
    let cursor = 0;
    for (let fills = 0; fills < MAX_FILLS_PER_BAR; fills++) {
      const trigger = this.nextTrigger(path, cursor, bar);
      if (!trigger) {
        break;
      }
      cursor = trigger.at;
      trigger.run(trigger.price);
    }
    this.updateTrailing(high, low);
  }

  /** process_orders_on_close fills, then equity statistics at the bar's close. */
  afterBar(bar: number) {
    if (this.options.processOnClose) {
      const close = this.bars.c[bar]!;
      const market = this.pending.filter(
        (order) => Number.isNaN(order.limit) && Number.isNaN(order.stop),
      );
      for (const order of market) {
        this.pending = this.pending.filter((item) => item !== order);
        this.execute(order, this.slipped(close, order));
      }
    }
    this.trackExcursions(bar);
    const equity = this.equity;
    this.peakEquity = Math.max(this.peakEquity, equity);
    this.troughEquity = Math.min(this.troughEquity, equity);
    this.maxDrawdown = Math.max(this.maxDrawdown, this.peakEquity - equity);
    this.maxRunup = Math.max(this.maxRunup, equity - this.troughEquity);
    const size = this.positionSize;
    this.maxContracts.all = Math.max(this.maxContracts.all, Math.abs(size));
    if (size > 0) {
      this.maxContracts.long = Math.max(this.maxContracts.long, size);
    } else {
      this.maxContracts.short = Math.max(this.maxContracts.short, -size);
    }
  }

  private trackExcursions(bar: number) {
    const high = this.bars.h[bar]!;
    const low = this.bars.l[bar]!;
    for (const trade of this.open) {
      const best = this.tradeProfit(trade, trade.dir > 0 ? high : low);
      const worst = this.tradeProfit(trade, trade.dir > 0 ? low : high);
      trade.maxRunup = Math.max(trade.maxRunup, best);
      trade.maxDrawdown = Math.max(trade.maxDrawdown, -worst);
    }
  }

  private updateTrailing(high: number, low: number) {
    for (const exit of this.exits.values()) {
      if (Number.isNaN(exit.trailOffset)) {
        continue;
      }
      for (const trade of this.matching(exit)) {
        const activation = this.trailActivation(exit, trade);
        const extreme = trade.dir > 0 ? high : low;
        if (!Number.isNaN(trade.trail)) {
          trade.trail =
            trade.dir > 0 ? Math.max(trade.trail, high) : Math.min(trade.trail, low);
        } else if (
          !Number.isNaN(activation) &&
          (trade.dir > 0 ? high >= activation : low <= activation)
        ) {
          trade.trail = extreme;
        }
      }
    }
  }

  private trailActivation(exit: ExitSpec, trade: OpenTrade): number {
    if (!Number.isNaN(exit.trailPrice)) {
      return exit.trailPrice;
    }
    if (!Number.isNaN(exit.trailPoints)) {
      return trade.price + trade.dir * exit.trailPoints * this.options.mintick;
    }

    return Number.NaN;
  }

  private matching(exit: ExitOrder): OpenTrade[] {
    return this.open.filter(
      (trade) => (!exit.from || trade.entryId === exit.from) && !exit.done.has(trade),
    );
  }

  /** The earliest order that triggers on the path at or after `cursor`. */
  private nextTrigger(path: number[], cursor: number, bar: number): Trigger | null {
    let best: Trigger | null = null;
    const consider = (candidate: Trigger | null) => {
      if (
        candidate &&
        (!best ||
          candidate.at < best.at - EPSILON ||
          (Math.abs(candidate.at - best.at) <= EPSILON &&
            candidate.sequence < best.sequence))
      ) {
        best = candidate;
      }
    };
    for (const order of this.pending) {
      if (order.bar >= bar) {
        continue;
      }
      const run = (price: number) => {
        this.pending = this.pending.filter((item) => item !== order);
        this.execute(order, price);
      };
      const buy = order.dir > 0;
      if (!Number.isNaN(order.limit) && !Number.isNaN(order.stop)) {
        // Stop-limit: the limit becomes active once the stop is reached.
        const stop = crossing(path, cursor, order.stop, buy ? 'up' : 'down');
        if (stop) {
          const limit = crossing(path, stop.at, order.limit, buy ? 'down' : 'up');
          consider(limit && { ...limit, sequence: order.sequence, run });
        }
      } else if (!Number.isNaN(order.limit)) {
        consider(
          trigger(path, cursor, order.limit, buy ? 'down' : 'up', order.sequence, run),
        );
      } else if (!Number.isNaN(order.stop)) {
        const hit = trigger(
          path,
          cursor,
          order.stop,
          buy ? 'up' : 'down',
          order.sequence,
          run,
        );
        consider(hit && { ...hit, price: this.slipped(hit.price, order) });
      } else if (cursor === 0) {
        consider({
          at: 0,
          price: this.slipped(path[0]!, order),
          sequence: order.sequence,
          run,
        });
      }
    }
    for (const exit of this.exits.values()) {
      for (const trade of this.matching(exit)) {
        exit.attached.add(trade);
        if (!Number.isNaN(exit.trailOffset)) {
          const hit = trailingStop(
            path,
            cursor,
            trade.dir,
            trade.trail,
            this.trailActivation(exit, trade),
            exit.trailOffset * this.options.mintick,
          );
          if (hit) {
            const slip = trade.dir * this.options.slippage * this.options.mintick;
            consider({
              ...hit,
              price: hit.price - slip,
              sequence: exit.sequence,
              run: (price: number) =>
                this.fillExit(exit, trade, price, exit.commentTrailing || exit.comment),
            });
          }
        }
        for (const leg of this.exitLegs(exit, trade)) {
          const run = (price: number) => this.fillExit(exit, trade, price, leg.comment);
          const hit = trigger(
            path,
            cursor,
            leg.price,
            leg.kind === 'limit'
              ? trade.dir > 0
                ? 'up'
                : 'down'
              : trade.dir > 0
                ? 'down'
                : 'up',
            exit.sequence,
            run,
          );
          consider(
            hit && leg.kind === 'stop'
              ? {
                  ...hit,
                  price:
                    hit.price - trade.dir * this.options.slippage * this.options.mintick,
                }
              : hit,
          );
        }
      }
    }

    return best;
  }

  private exitLegs(exit: ExitOrder, trade: OpenTrade) {
    const tick = this.options.mintick;
    const legs: { kind: 'limit' | 'stop'; price: number; comment: string }[] = [];
    const limit = !Number.isNaN(exit.limit)
      ? exit.limit
      : !Number.isNaN(exit.profit)
        ? trade.price + trade.dir * exit.profit * tick
        : Number.NaN;
    if (!Number.isNaN(limit)) {
      legs.push({
        kind: 'limit',
        price: limit,
        comment: exit.commentProfit || exit.comment,
      });
    }
    const stop = !Number.isNaN(exit.stop)
      ? exit.stop
      : !Number.isNaN(exit.loss)
        ? trade.price - trade.dir * exit.loss * tick
        : Number.NaN;
    if (!Number.isNaN(stop)) {
      legs.push({ kind: 'stop', price: stop, comment: exit.commentLoss || exit.comment });
    }

    return legs;
  }

  private fillExit(exit: ExitOrder, trade: OpenTrade, price: number, comment: string) {
    let qty = trade.qty;
    if (!Number.isNaN(exit.qty)) {
      qty = Math.min(qty, exit.qty);
    } else if (!Number.isNaN(exit.qtyPercent)) {
      qty = (trade.qty * Math.max(0, Math.min(100, exit.qtyPercent))) / 100;
    }
    exit.done.add(trade);
    this.closeTrade(trade, qty, price, exit.id, comment, this.nextOrder());
    this.dropFinishedExits();
  }

  private dropFinishedExits() {
    for (const [id, exit] of this.exits) {
      if (
        exit.attached.size &&
        [...exit.attached].every((trade) => !this.open.includes(trade))
      ) {
        this.exits.delete(id);
      }
    }
  }

  private slipped(price: number, order: PendingOrder): number {
    return price + order.dir * this.options.slippage * this.options.mintick;
  }

  private nextOrder(): number {
    this.orderNumber += 1;

    return this.orderNumber;
  }

  // ---------- fills ----------

  private execute(order: PendingOrder, price: number) {
    const current = this.direction();
    if (order.kind === 'close') {
      this.closeTrades(
        order.id || null,
        order.qty,
        order.qtyPercent,
        price,
        order.id || 'Close position order',
        order.comment,
        this.nextOrder(),
      );

      return;
    }
    const allowed = this.allowed === 'all' || (this.allowed === 'long') === order.dir > 0;
    const qty = order.qty ?? 0;
    if (order.kind === 'entry') {
      if (current === -order.dir) {
        // A reversing entry closes the whole opposite position first.
        const number = this.nextOrder();
        this.closeTrades(null, null, Number.NaN, price, order.id, order.comment, number);
        if (allowed && qty > 0) {
          this.openTrade(order, qty, price, number);
        }

        return;
      }
      if (!allowed || qty <= 0) {
        return;
      }
      if (
        current === order.dir &&
        this.open.length >= Math.max(1, this.options.pyramiding)
      ) {
        return;
      }
      this.openTrade(order, qty, price, this.nextOrder());

      return;
    }
    // strategy.order: nets against the opposite position, the rest opens a new trade.
    const number = this.nextOrder();
    let remaining = qty;
    if (current === -order.dir) {
      const reduce = Math.min(remaining, Math.abs(this.positionSize));
      this.closeTrades(null, reduce, Number.NaN, price, order.id, order.comment, number);
      remaining -= reduce;
    }
    if (remaining > EPSILON && allowed) {
      this.openTrade(order, remaining, price, number);
    }
  }

  private commission(price: number, qty: number): number {
    const { commissionType, commissionValue, pointValue } = this.options;
    if (!commissionValue) {
      return 0;
    }
    if (commissionType === 'cash_per_contract') {
      return qty * commissionValue;
    }
    if (commissionType === 'cash_per_order') {
      return commissionValue;
    }

    return (price * qty * pointValue * commissionValue) / 100;
  }

  private openTrade(order: PendingOrder, qty: number, price: number, number: number) {
    this.open.push({
      entryId: order.id,
      dir: order.dir,
      qty,
      price,
      bar: this.bar,
      time: this.bars.t[this.bar]!,
      comment: order.comment,
      order: number,
      commission: this.commission(price, qty),
      maxRunup: 0,
      maxDrawdown: 0,
      trail: Number.NaN,
    });
  }

  /** Closes trades (all, or the ones entered with `id`) FIFO, optionally partially. */
  private closeTrades(
    id: string | null,
    qty: number | null,
    qtyPercent: number,
    price: number,
    exitId: string,
    comment: string,
    number: number,
  ) {
    const targets = this.open.filter((trade) => id === null || trade.entryId === id);
    const total = targets.reduce((sum, trade) => sum + trade.qty, 0);
    let remaining =
      qty !== null && !Number.isNaN(qty)
        ? Math.min(qty, total)
        : !Number.isNaN(qtyPercent)
          ? (total * Math.max(0, Math.min(100, qtyPercent))) / 100
          : total;
    const ordered =
      this.options.closeEntriesRule === 'ANY'
        ? targets
        : [...targets].sort((a, b) => a.order - b.order);
    for (const trade of ordered) {
      if (remaining <= EPSILON) {
        break;
      }
      const part = Math.min(trade.qty, remaining);
      remaining -= part;
      this.closeTrade(trade, part, price, exitId, comment, number);
    }
    this.dropFinishedExits();
  }

  private closeTrade(
    trade: OpenTrade,
    qty: number,
    price: number,
    exitId: string,
    comment: string,
    number: number,
  ) {
    const share = trade.qty > 0 ? qty / trade.qty : 1;
    const entryCommission = trade.commission * share;
    const commission = entryCommission + this.commission(price, qty);
    const profit =
      trade.dir * (price - trade.price) * qty * this.options.pointValue - commission;
    this.closed.push({
      entryId: trade.entryId,
      exitId,
      dir: trade.dir,
      qty,
      entryPrice: trade.price,
      exitPrice: price,
      entryBar: trade.bar,
      exitBar: this.bar,
      entryTime: trade.time,
      exitTime: this.bars.t[this.bar]!,
      comment: trade.comment,
      exitComment: comment,
      profit,
      commission,
      maxRunup: trade.maxRunup * share,
      maxDrawdown: trade.maxDrawdown * share,
      eo: trade.order,
      xo: number,
    });
    this.netProfit += profit;
    if (profit > 0) {
      this.grossProfit += profit;
    } else if (profit < 0) {
      this.grossLoss -= profit;
    }
    trade.qty -= qty;
    trade.commission -= entryCommission;
    if (trade.qty <= EPSILON) {
      this.open.splice(this.open.indexOf(trade), 1);
    }
  }

  // ---------- export ----------

  export(): {
    summary: JsonObject;
    trades: JsonObject[];
    open: JsonObject[];
    report: JsonObject;
  } {
    const wins = this.closed.filter((trade) => trade.profit > 0).length;
    const losses = this.closed.filter((trade) => trade.profit < 0).length;

    return {
      summary: {
        initialCapital: this.options.initialCapital,
        netProfit: this.netProfit,
        grossProfit: this.grossProfit,
        grossLoss: this.grossLoss,
        openProfit: this.openProfit(this.bars.c.at(-1) ?? Number.NaN),
        equity:
          this.options.initialCapital +
          this.netProfit +
          this.openProfit(this.bars.c.at(-1) ?? Number.NaN),
        closedTrades: this.closed.length,
        winTrades: wins,
        lossTrades: losses,
        maxDrawdown: this.maxDrawdown,
        positionSize: this.positionSize,
      },
      trades: this.closed.map((trade) => ({ ...trade })),
      open: this.open.map((trade) => ({
        entryId: trade.entryId,
        dir: trade.dir,
        qty: trade.qty,
        price: trade.price,
        bar: trade.bar,
        time: trade.time,
        comment: trade.comment,
        eo: trade.order,
      })),
      report: {},
    };
  }
}

/** First time at or after `cursor` when the path reaches `level` moving `way`. */
function crossing(
  path: number[],
  cursor: number,
  level: number,
  way: 'up' | 'down',
): { at: number; price: number } | null {
  const reached = (price: number) => (way === 'up' ? price >= level : price <= level);
  const segment = Math.min(path.length - 2, Math.floor(cursor));
  const fraction = cursor - segment;
  const start = path[segment]! + (path[segment + 1]! - path[segment]!) * fraction;
  if (reached(start)) {
    // Already through the level: at the open this is a gap fill at the open price.
    return { at: cursor, price: cursor === 0 ? start : level };
  }
  for (let index = segment; index < path.length - 1; index++) {
    const from = index === segment ? start : path[index]!;
    const to = path[index + 1]!;
    if (reached(to) && to !== from) {
      const local = (level - path[index]!) / (path[index + 1]! - path[index]!);

      return {
        at: index + Math.max(local, index === segment ? fraction : 0),
        price: level,
      };
    }
  }

  return null;
}

/**
 * A limit/stop trigger. `way` is the price direction that fills it: buy limit and sell
 * stop fill moving down, buy stop and sell limit fill moving up.
 */
function trigger(
  path: number[],
  cursor: number,
  level: number,
  way: 'up' | 'down',
  sequence: number,
  run: (price: number) => void,
): Trigger | null {
  const hit = crossing(path, cursor, level, way);
  if (!hit) {
    return null;
  }

  // A limit order that the open gapped through fills at the (better) open price; a stop
  // fills at the (worse) open price. Both equal the path start price.
  return { ...hit, sequence, run };
}

/**
 * Trailing stop along the intrabar path: active once price reaches `activation` (or
 * already active with `extreme`), it follows the best price and fills when price
 * retraces by `offset`.
 */
function trailingStop(
  path: number[],
  cursor: number,
  dir: Direction,
  extreme: number,
  activation: number,
  offset: number,
): { at: number; price: number } | null {
  // Work on long-side prices; a short trade mirrors them.
  const points = path.map((price) => dir * price);
  let best = Number.isNaN(extreme) ? Number.NaN : dir * extreme;
  const activate = dir * activation;
  const segment = Math.min(points.length - 2, Math.floor(cursor));
  const fraction = cursor - segment;
  for (let index = segment; index < points.length - 1; index++) {
    const begin = index === segment ? fraction : 0;
    const from = points[index]! + (points[index + 1]! - points[index]!) * begin;
    const to = points[index + 1]!;
    if (Number.isNaN(best)) {
      if (Number.isNaN(activate) || Math.max(from, to) < activate) {
        continue;
      }
      best = Math.max(from, activate);
    }
    best = Math.max(best, from);
    const stop = best - offset;
    if (from <= stop) {
      return { at: index + begin, price: dir * from };
    }
    if (to > from) {
      best = Math.max(best, to);
    } else if (to <= stop) {
      const local = (stop - points[index]!) / (to - points[index]!);

      return { at: index + local, price: dir * stop };
    }
  }

  return null;
}
