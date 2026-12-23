import {
  compareTickPosition,
  type ReplayTickEvent,
  type ReplayTickPosition,
} from './replay.ts';

export type ReplaySide = 'BUY' | 'SELL';
export type ReplayOrderKind = 'MARKET' | 'LIMIT' | 'STOP';
export type ReplayInstrument = {
  symbol: string;
  tickSize: number;
  valuePerPrice: number;
  minLot: number;
  lotStep: number;
  maxLot: number;
};
export type ReplayQuote = ReplayTickEvent;
export type PartialTakeProfit = { id: string; price: number; quantity: number };
export type ReplayOrder = {
  id: string;
  symbol: string;
  side: ReplaySide;
  kind: ReplayOrderKind;
  quantity: number;
  price?: number;
  stopLoss: number | null;
  takeProfit: number | null;
  breakEvenTrigger?: number | null;
  partialTakeProfits?: PartialTakeProfit[];
  instrument: ReplayInstrument;
  createdAt: number;
  /** Optional grid/cluster tag. */
  group?: string;
};
export type ReplayPosition = ReplayOrder & {
  entryPrice: number;
  openedAt: number;
  entryBid: number;
  entryAsk: number;
  entryFee: number;
  /** Accrued swap (live/paper only), account money, negative = cost. */
  swap?: number;
};
export type ReplayDeal = ReplayPosition & {
  dealId: string;
  closedAt: number;
  exitPrice: number;
  exitBid: number;
  exitAsk: number;
  grossPnl: number;
  fees: number;
  netPnl: number;
  reason: 'Manual' | 'SL' | 'TP' | 'Partial TP';
};
export type BrokerSettings = {
  startingBalance: number;
  currency: string;
  commissionPerLotSide: number;
};
export type ReplayBook = {
  balance: number;
  positions: ReplayPosition[];
  orders: ReplayOrder[];
  deals: ReplayDeal[];
  quotes: Record<string, ReplayQuote>;
  peakEquity: number;
  maxDrawdown: number;
  maxDrawdownPercent: number;
  equityCurve: { time: number; equity: number }[];
  log: { time: number; message: string }[];
};
export type BrokerAction =
  | { type: 'place'; order: ReplayOrder }
  | {
      type: 'modify';
      id: string;
      changes: {
        price?: number;
        stopLoss?: number | null;
        takeProfit?: number | null;
        breakEvenTrigger?: number | null;
        partialTakeProfits?: PartialTakeProfit[];
      };
    }
  | { type: 'close'; id: string; quantity?: number }
  | { type: 'cancel'; id: string };
export type BrokerCommand = {
  id: string;
  at: number;
  position: ReplayTickPosition | null;
  quote: ReplayQuote;
  action: BrokerAction;
};

export function emptyReplayBook(settings: BrokerSettings): ReplayBook {
  return {
    balance: settings.startingBalance,
    positions: [],
    orders: [],
    deals: [],
    quotes: {},
    peakEquity: settings.startingBalance,
    maxDrawdown: 0,
    maxDrawdownPercent: 0,
    equityCurve: [],
    log: [],
  };
}
export function validReplayQuote(quote: ReplayQuote | undefined): quote is ReplayQuote {
  return (
    !!quote &&
    Number.isFinite(quote.bid) &&
    Number.isFinite(quote.ask) &&
    quote.bid > 0 &&
    quote.ask >= quote.bid &&
    Number.isFinite(quote.timeMs) &&
    quote.timeMs > 0 &&
    Number.isInteger(quote.sequence) &&
    quote.sequence >= 0
  );
}
export function replayPositionPnl(
  position: ReplayPosition,
  quote: ReplayQuote | undefined,
): number {
  if (!validReplayQuote(quote)) {
    return 0;
  }
  const exit = position.side === 'BUY' ? quote.bid : quote.ask;

  return (
    (exit - position.entryPrice) *
    (position.side === 'BUY' ? 1 : -1) *
    position.quantity *
    position.instrument.valuePerPrice
  );
}
export function replayEquity(book: ReplayBook): number {
  return (
    book.balance +
    book.positions.reduce(
      (sum, p) => sum + replayPositionPnl(p, book.quotes[p.symbol]),
      0,
    )
  );
}
export function roundReplayPrice(price: number, instrument: ReplayInstrument): number {
  return Number(
    (Math.round(price / instrument.tickSize) * instrument.tickSize).toPrecision(12),
  );
}

function validateQuantity(quantity: number, instrument: ReplayInstrument) {
  if (
    !Number.isFinite(quantity) ||
    quantity < instrument.minLot - 1e-9 ||
    quantity > instrument.maxLot ||
    Math.abs(quantity / instrument.lotStep - Math.round(quantity / instrument.lotStep)) >
      1e-6
  ) {
    throw new Error(
      `Volume must be ${instrument.minLot}–${instrument.maxLot} lots in steps of ${instrument.lotStep}.`,
    );
  }
}

function validatePriceStep(price: number, instrument: ReplayInstrument) {
  if (
    Math.abs(price / instrument.tickSize - Math.round(price / instrument.tickSize)) > 1e-5
  ) {
    throw new Error(
      `Price must follow the instrument tick size (${instrument.tickSize}).`,
    );
  }
}

function validateBrackets(order: ReplayOrder, reference: number) {
  const sign = order.side === 'BUY' ? 1 : -1;
  if (
    order.stopLoss != null &&
    (!Number.isFinite(order.stopLoss) ||
      order.stopLoss <= 0 ||
      (order.stopLoss - reference) * sign >= 0)
  ) {
    throw new Error(
      order.side === 'BUY'
        ? 'Buy SL must be below Bid / pending entry.'
        : 'Sell SL must be above Ask / pending entry.',
    );
  }
  if (
    order.takeProfit != null &&
    (!Number.isFinite(order.takeProfit) ||
      order.takeProfit <= 0 ||
      (order.takeProfit - reference) * sign <= 0)
  ) {
    throw new Error(
      order.side === 'BUY'
        ? 'Buy TP must be above Bid / pending entry.'
        : 'Sell TP must be below Ask / pending entry.',
    );
  }
  if (order.stopLoss != null) {
    validatePriceStep(order.stopLoss, order.instrument);
  }
  if (order.takeProfit != null) {
    validatePriceStep(order.takeProfit, order.instrument);
  }
  let remaining = order.quantity;
  const ids = new Set<string>();
  for (const target of [...(order.partialTakeProfits ?? [])].sort(
    (a, b) => (a.price - b.price) * sign,
  )) {
    if (!target.id || ids.has(target.id)) {
      throw new Error('Partial TP levels need unique IDs.');
    }
    ids.add(target.id);
    if (
      !Number.isFinite(target.price) ||
      target.price <= 0 ||
      (target.price - reference) * sign <= 0
    ) {
      throw new Error(
        'Partial TP must be on the profitable side of the current exit / pending entry.',
      );
    }
    if (order.takeProfit != null && (target.price - order.takeProfit) * sign > 0) {
      throw new Error('Partial TP must be before the final take profit.');
    }
    validatePriceStep(target.price, order.instrument);
    validateQuantity(target.quantity, order.instrument);
    remaining = Number((remaining - target.quantity).toFixed(8));
    if (remaining < -1e-9) {
      throw new Error('Partial TP volume exceeds the position.');
    }
    if (remaining > 1e-9) {
      validateQuantity(remaining, order.instrument);
    }
  }
}

/** Keep nearer targets first when a manual partial close reduces available lots. */
function fitTargets(
  targets: PartialTakeProfit[] | undefined,
  quantity: number,
  instrument: ReplayInstrument,
  side: ReplaySide,
) {
  let remaining = quantity;

  return [...(targets ?? [])]
    .sort((a, b) => (a.price - b.price) * (side === 'BUY' ? 1 : -1))
    .flatMap((target) => {
      if (remaining < instrument.minLot - 1e-9) {
        return [];
      }
      let lots = Number(
        (
          Math.floor((Math.min(target.quantity, remaining) + 1e-9) / instrument.lotStep) *
          instrument.lotStep
        ).toFixed(8),
      );
      if (lots < instrument.minLot - 1e-9) {
        return [];
      }
      const rest = Number((remaining - lots).toFixed(8));
      if (rest > 1e-9 && rest < instrument.minLot - 1e-9) {
        lots = remaining;
      }
      remaining = Number((remaining - lots).toFixed(8));

      return [{ ...target, quantity: lots }];
    });
}

function validatePending(order: ReplayOrder, quote: ReplayQuote) {
  const price = order.price;
  if (price == null || !Number.isFinite(price) || price <= 0) {
    throw new Error('Enter a valid pending entry price.');
  }
  validatePriceStep(price, order.instrument);
  const quotePrice = order.side === 'BUY' ? quote.ask : quote.bid;
  const direction = order.side === 'BUY' ? 1 : -1;
  const mustBeAbove = (order.kind === 'STOP') === (order.side === 'BUY');
  if ((price - quotePrice) * direction * (order.kind === 'LIMIT' ? -1 : 1) <= 0) {
    throw new Error(
      `${order.side} ${order.kind}: entry must be ${mustBeAbove ? 'above' : 'below'} ${order.side === 'BUY' ? 'Ask' : 'Bid'}.`,
    );
  }
  validateBrackets(order, price);
}

function mark(book: ReplayBook, time: number) {
  const equity = replayEquity(book);
  book.peakEquity = Math.max(book.peakEquity, equity);
  const drawdown = book.peakEquity - equity;
  book.maxDrawdown = Math.max(book.maxDrawdown, drawdown);
  book.maxDrawdownPercent = Math.max(
    book.maxDrawdownPercent,
    book.peakEquity > 0 ? (drawdown / book.peakEquity) * 100 : 0,
  );
  const last = book.equityCurve.at(-1);
  // Keep one point per minute; drawdown is still measured on every tick.
  if (last && Math.floor(last.time / 60_000) === Math.floor(time / 60_000)) {
    Object.assign(last, { time, equity });
  } else {
    book.equityCurve.push({ time, equity });
  }
}

function fill(
  book: ReplayBook,
  order: ReplayOrder,
  quote: ReplayQuote,
  settings: BrokerSettings,
) {
  const fee = order.quantity * settings.commissionPerLotSide;
  book.positions.push({
    ...order,
    entryPrice: order.side === 'BUY' ? quote.ask : quote.bid,
    openedAt: quote.timeMs,
    entryBid: quote.bid,
    entryAsk: quote.ask,
    entryFee: fee,
  });
  book.balance -= fee;
  book.log.push({
    time: quote.timeMs,
    message: `${order.side} ${order.quantity} ${order.symbol} filled at ${order.side === 'BUY' ? quote.ask : quote.bid}`,
  });
}

function close(
  book: ReplayBook,
  position: ReplayPosition,
  quote: ReplayQuote,
  settings: BrokerSettings,
  reason: ReplayDeal['reason'],
  quantity = position.quantity,
) {
  validateQuantity(quantity, position.instrument);
  if (quantity > position.quantity + 1e-9) {
    throw new Error('Close volume exceeds the position.');
  }
  const remaining = Number((position.quantity - quantity).toFixed(8));
  if (remaining > 1e-9) {
    validateQuantity(remaining, position.instrument);
  }
  const fraction = quantity / position.quantity;
  const grossPnl = replayPositionPnl(position, quote) * fraction;
  const exitFee = quantity * settings.commissionPerLotSide;
  const entryFee = position.entryFee * fraction;
  book.balance += grossPnl - exitFee;
  book.deals.push({
    ...position,
    quantity,
    entryFee,
    dealId: `${position.id}:${book.deals.length}`,
    closedAt: quote.timeMs,
    exitPrice: position.side === 'BUY' ? quote.bid : quote.ask,
    exitBid: quote.bid,
    exitAsk: quote.ask,
    grossPnl,
    fees: entryFee + exitFee,
    netPnl: grossPnl - entryFee - exitFee,
    reason,
  });
  book.positions = book.positions.filter((p) => p.id !== position.id);
  if (remaining > 1e-9) {
    book.positions.push({
      ...position,
      quantity: remaining,
      entryFee: position.entryFee - entryFee,
      partialTakeProfits: fitTargets(
        position.partialTakeProfits,
        remaining,
        position.instrument,
        position.side,
      ),
    });
  }
  book.log.push({
    time: quote.timeMs,
    message: `${reason}: closed ${quantity} ${position.symbol} at ${position.side === 'BUY' ? quote.bid : quote.ask}`,
  });
}

function executeTick(book: ReplayBook, tick: ReplayQuote, settings: BrokerSettings) {
  if (!validReplayQuote(tick)) {
    return;
  }
  book.quotes[tick.symbol] = tick;
  for (const sourceOrder of [...book.orders]) {
    const order = sourceOrder;
    if (order.symbol !== tick.symbol) {
      continue;
    }
    const price = order.side === 'BUY' ? tick.ask : tick.bid;
    const sign = (order.side === 'BUY' ? 1 : -1) * (order.kind === 'LIMIT' ? -1 : 1);
    if ((price - order.price!) * sign >= 0) {
      book.orders = book.orders.filter((o) => o.id !== order.id);
      fill(book, order, tick, settings);
    }
  }
  for (const sourcePosition of [...book.positions]) {
    let position = sourcePosition;
    if (position.symbol !== tick.symbol) {
      continue;
    }
    const exit = position.side === 'BUY' ? tick.bid : tick.ask;
    const sign = position.side === 'BUY' ? 1 : -1;
    if (
      position.breakEvenTrigger != null &&
      (exit - position.breakEvenTrigger) * sign >= 0
    ) {
      position = { ...position, stopLoss: position.entryPrice, breakEvenTrigger: null };
      book.positions = book.positions.map((item) =>
        item.id === position.id ? position : item,
      );
      book.log.push({
        time: tick.timeMs,
        message: `${position.symbol} stop loss moved to break-even at ${position.entryPrice}`,
      });
    }
    const stop = position.stopLoss != null && (exit - position.stopLoss) * sign <= 0;
    const target =
      position.takeProfit != null && (exit - position.takeProfit) * sign >= 0;
    if (stop) {
      close(book, position, tick, settings, 'SL');
      continue;
    }
    for (const level of [...(position.partialTakeProfits ?? [])].sort(
      (a, b) => (a.price - b.price) * sign,
    )) {
      if ((exit - level.price) * sign < 0) {
        continue;
      }
      const current = book.positions.find((p) => p.id === position.id);
      if (!current) {
        break;
      }
      const active = current.partialTakeProfits?.find((p) => p.id === level.id);
      if (!active) {
        continue;
      }
      const changed = {
        ...current,
        partialTakeProfits: current.partialTakeProfits?.filter((p) => p.id !== level.id),
      };
      close(
        book,
        changed,
        tick,
        settings,
        'Partial TP',
        Math.min(active.quantity, current.quantity),
      );
    }
    const current = book.positions.find((p) => p.id === position.id);
    if (target && current) {
      close(book, current, tick, settings, 'TP');
    }
  }
  mark(book, tick.timeMs);
}

function executeCommand(
  book: ReplayBook,
  command: BrokerCommand,
  settings: BrokerSettings,
) {
  const { action, quote } = command;
  if (!validReplayQuote(quote)) {
    throw new Error('Historical Bid/Ask is unavailable.');
  }
  book.quotes[quote.symbol] = quote;
  if (action.type === 'place') {
    const order = action.order;
    validateQuantity(order.quantity, order.instrument);
    if (
      !Number.isFinite(order.instrument.valuePerPrice) ||
      !(order.instrument.valuePerPrice > 0) ||
      !Number.isFinite(order.instrument.tickSize) ||
      !(order.instrument.tickSize > 0)
    ) {
      throw new Error('Missing instrument contract / tick value.');
    }
    if (order.kind === 'MARKET') {
      validateBrackets(order, order.side === 'BUY' ? quote.bid : quote.ask);
      fill(book, order, { ...quote, timeMs: command.at }, settings);
    } else {
      validatePending(order, quote);
      book.orders.push(order);
      book.log.push({
        time: command.at,
        message: `${order.side} ${order.kind} ${order.quantity} ${order.symbol} placed at ${order.price}`,
      });
    }
  } else if (action.type === 'cancel') {
    const order = book.orders.find((o) => o.id === action.id);
    if (!order) {
      throw new Error('Pending order no longer exists.');
    }
    book.orders = book.orders.filter((o) => o.id !== action.id);
    book.log.push({
      time: command.at,
      message: `${order.symbol} pending order cancelled`,
    });
  } else if (action.type === 'close') {
    const position = book.positions.find((p) => p.id === action.id);
    if (!position) {
      throw new Error('Position no longer exists.');
    }
    close(
      book,
      position,
      { ...quote, timeMs: command.at },
      settings,
      'Manual',
      action.quantity,
    );
  } else {
    const position = book.positions.find((p) => p.id === action.id);
    const pending = book.orders.find((o) => o.id === action.id);
    const original = position ?? pending;
    if (!original) {
      throw new Error('Order no longer exists.');
    }
    if (position && action.changes.price != null) {
      throw new Error('Filled entry prices cannot be moved.');
    }
    const changed = { ...original, ...action.changes };
    if (action.changes.breakEvenTrigger != null) {
      if (
        !Number.isFinite(action.changes.breakEvenTrigger) ||
        action.changes.breakEvenTrigger <= 0
      ) {
        throw new Error('BE trigger must be a positive price.');
      }
      validatePriceStep(action.changes.breakEvenTrigger, changed.instrument);
      const entry = position ? position.entryPrice : pending!.price!;
      if (
        (action.changes.breakEvenTrigger - entry) * (changed.side === 'BUY' ? 1 : -1) <=
        0
      ) {
        throw new Error(
          'BE trigger must be beyond the entry in the profitable direction.',
        );
      }
    }
    if (pending) {
      validatePending(changed, quote);
    } else {
      validateBrackets(changed, changed.side === 'BUY' ? quote.bid : quote.ask);
    }
    if (pending) {
      book.orders = book.orders.map((o) => (o.id === action.id ? changed : o));
    } else {
      book.positions = book.positions.map((p) =>
        p.id === action.id ? { ...p, ...action.changes } : p,
      );
    }
    book.log.push({
      time: command.at,
      message: `${original.symbol}: ${Object.entries(action.changes)
        .map(([key, value]) => `${key} → ${value ?? 'off'}`)
        .join(', ')}`,
    });
  }
  mark(book, command.at);
}

export function compareReplayCursor(
  a: { at: number; position: ReplayTickPosition | null },
  b: { at: number; position: ReplayTickPosition | null },
): number {
  return (
    a.at - b.at ||
    (a.position && b.position
      ? compareTickPosition(a.position, b.position)
      : a.position
        ? -1
        : b.position
          ? 1
          : 0)
  );
}
export function commandVisible(
  command: BrokerCommand,
  at: number,
  position: ReplayTickPosition | null,
): boolean {
  return compareReplayCursor(command, { at, position }) <= 0;
}
/** Merge commands and historical quotes in exact tick order, including multiple ticks in the same millisecond. */
export function runReplayEvents(
  source: ReplayBook,
  settings: BrokerSettings,
  ticks: ReplayQuote[],
  commands: BrokerCommand[] = [],
): ReplayBook {
  if (!ticks.length && !commands.length) {
    return source;
  }
  const book: ReplayBook = {
    ...source,
    positions: [...source.positions],
    orders: [...source.orders],
    deals: [...source.deals],
    quotes: { ...source.quotes },
    equityCurve: [...source.equityCurve],
    log: [...source.log],
  };
  // mark() only edits the last historical point. Older points are immutable;
  // copying the entire curve for every replay tick made long sessions costly.
  if (book.equityCurve.length) {
    book.equityCurve[book.equityCurve.length - 1] = { ...book.equityCurve.at(-1)! };
  }
  if (!commands.length) {
    const compare = (a: ReplayQuote, b: ReplayQuote) =>
      a.timeMs - b.timeMs || compareTickPosition(a, b);
    const ordered = ticks.every(
      (tick, index) => index === 0 || compare(ticks[index - 1]!, tick) <= 0,
    )
      ? ticks
      : [...ticks].sort(compare);
    for (const tick of ordered) {
      executeTick(book, tick, settings);
    }
  } else {
    const events = [
      ...ticks.map((tick) => ({
        at: tick.timeMs,
        position: {
          symbol: tick.symbol,
          sequence: tick.sequence,
        } as ReplayTickPosition | null,
        tick,
        command: null as BrokerCommand | null,
        index: 0,
      })),
      ...commands.map((command, index) => ({
        at: command.at,
        position: command.position,
        tick: null as ReplayQuote | null,
        command,
        index,
      })),
    ].sort(
      (a, b) =>
        compareReplayCursor(a, b) ||
        Number(!!a.command) - Number(!!b.command) ||
        a.index - b.index,
    );
    for (const event of events) {
      if (event.tick) {
        executeTick(book, event.tick, settings);
      } else {
        executeCommand(book, event.command!, settings);
      }
    }
  }
  if (
    book.positions.length === source.positions.length &&
    book.positions.every((position, index) => position === source.positions[index])
  ) {
    book.positions = source.positions;
  }
  if (
    book.orders.length === source.orders.length &&
    book.orders.every((order, index) => order === source.orders[index])
  ) {
    book.orders = source.orders;
  }
  if (book.deals.length === source.deals.length) {
    book.deals = source.deals;
  }
  if (book.log.length === source.log.length) {
    book.log = source.log;
  }

  return book;
}
export function replayStats(book: ReplayBook, settings: BrokerSettings) {
  const wins = book.deals.filter((deal) => deal.netPnl > 0);
  const losses = book.deals.filter((deal) => deal.netPnl < 0);
  const profit = wins.reduce((sum, deal) => sum + deal.netPnl, 0);
  const loss = -losses.reduce((sum, deal) => sum + deal.netPnl, 0);
  const net = book.deals.reduce((sum, deal) => sum + deal.netPnl, 0);

  return {
    net,
    equity: replayEquity(book),
    floating: replayEquity(book) - book.balance,
    returnPercent:
      ((replayEquity(book) - settings.startingBalance) / settings.startingBalance) * 100,
    trades: book.deals.length,
    wins: wins.length,
    losses: losses.length,
    winRate: book.deals.length ? (wins.length / book.deals.length) * 100 : 0,
    profitFactor: loss > 0 ? profit / loss : profit > 0 ? Infinity : 0,
    expectancy: book.deals.length ? net / book.deals.length : 0,
    fees:
      book.deals.reduce((sum, deal) => sum + deal.fees, 0) +
      book.positions.reduce((sum, p) => sum + p.entryFee, 0),
  };
}
