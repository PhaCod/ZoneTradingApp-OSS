import type { IctBar } from '../ict/engine.ts';
import type { Values } from '../overlay-indicators/settings.ts';
import { STRATEGIES } from './settings.ts';
type Signal = {
  buy: boolean;
  strategy: number;
  bar: number;
  top: number;
  bottom: number;
  entry: number;
  high: number;
  low: number;
  start: number;
  end: number;
  weight: number;
};
type Block = {
  top: number;
  bottom: number;
  buy: boolean;
  bar: number;
  time: number;
  flipped: boolean;
  used: boolean;
};
export type Fusion = Omit<Signal, 'strategy' | 'weight'> & {
  count: number;
  score: number;
  names: string;
  active: boolean;
  mitigated: boolean;
  finish: number;
  sl: number;
  tp1: number;
  tp2: number;
  atr: number;
  tp1hit: boolean;
  tp2hit: boolean;
  slhit: boolean;
  accepted: number;
};
export type StructureBreak = {
  buy: boolean;
  change: boolean;
  price: number;
  start: number;
  end: number;
};
const minuteOfDay = (value: string) => {
  const m = /^(\d{2}):(\d{2})$/.exec(value);

  return m && Number(m[1]) < 24 && Number(m[2]) < 60
    ? Number(m[1]) * 60 + Number(m[2])
    : -1;
};

/** Closed-bar port of the supplied MQL engine. All pivots/ATR use data available at that bar. */
export class FusionEngine {
  bars: IctBar[] = [];
  zones: Fusion[] = [];
  breaks: StructureBreak[] = [];
  vwap: number[] = [];
  swingHigh = 0;
  swingLow = 0;
  highBar = -1;
  lowBar = -1;
  private highReady = false;
  private lowReady = false;
  private trend = 0;
  private pool: Signal[] = [];
  private pending: Fusion[] = [];
  private blocks: Record<string, Block[]> = {};
  private lastBuy = -9999;
  private lastSell = -9999;
  private at = -1;
  private atrs: number[] = [];
  private tr: number[] = [];
  private trSum = 0;
  private pv = 0;
  private volume = 0;
  private day = '';
  private clock: Intl.DateTimeFormat;
  processed = 0;
  readonly values: Values;
  readonly seconds: number;
  readonly tickSize: number;
  constructor(values: Values, seconds: number, tickSize: number) {
    this.values = values;
    this.seconds = seconds;
    this.tickSize = tickSize;
    this.clock = new Intl.DateTimeFormat('en-GB', {
      timeZone: String(values.timeZone),
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  }
  private n(key: string) {
    return Number(this.values[key]);
  }
  private b(key: string) {
    return this.values[key] === true;
  }
  private body(i: number) {
    const r = this.bars[i]!;

    return Math.abs(r.close - r.open);
  }
  private range(i: number) {
    const r = this.bars[i]!;

    return r.high - r.low;
  }
  private bull(i: number) {
    const r = this.bars[i]!;

    return r.close > r.open;
  }
  private bear(i: number) {
    const r = this.bars[i]!;

    return r.close < r.open;
  }
  private hi(i: number) {
    const r = this.bars[i]!;

    return this.b('useBody') ? Math.max(r.open, r.close) : r.high;
  }
  private lo(i: number) {
    const r = this.bars[i]!;

    return this.b('useBody') ? Math.min(r.open, r.close) : r.low;
  }
  private pivot(i: number, span: number, high: boolean) {
    if (i < span || i + span > this.at) {
      return 0;
    }
    const value = high ? this.bars[i]!.high : this.bars[i]!.low;
    for (let j = i - span; j <= i + span; j++) {
      if (j !== i && (high ? this.bars[j]!.high >= value : this.bars[j]!.low <= value)) {
        return 0;
      }
    }

    return value;
  }
  private session(i: number) {
    const parts = Object.fromEntries(
      this.clock.formatToParts(this.bars[i]!.time * 1000).map((p) => [p.type, p.value]),
    );

    return {
      day: parts.year! + parts.month! + parts.day!,
      minute: Number(parts.hour) * 60 + Number(parts.minute),
    };
  }
  private signal(
    id: number,
    buy: boolean,
    i: number,
    start: number,
    top: number,
    bottom: number,
    multiplier = 1,
  ): Signal {
    const r = this.bars[i]!;

    return {
      buy,
      strategy: id,
      bar: i,
      top,
      bottom,
      entry: r.close,
      high: r.high,
      low: r.low,
      start: this.bars[Math.max(0, start)]!.time,
      end: r.time,
      weight: this.n('weight' + STRATEGIES[id]) * multiplier,
    };
  }
  private list(key: string) {
    return (this.blocks[key] ??= []);
  }
  private push(
    key: string,
    top: number,
    bottom: number,
    buy: boolean,
    bar: number,
    time = this.bars[bar]!.time,
  ) {
    this.list(key).push({ top, bottom, buy, bar, time, flipped: false, used: false });
  }
  private trim(key: string, max: number) {
    const a = this.list(key);
    if (a.length > max) {
      a.splice(0, a.length - max);
    }
  }
  private from(block: Block, id: number, buy: boolean, i: number) {
    return {
      ...this.signal(id, buy, i, block.bar, block.top, block.bottom),
      start: block.time,
    };
  }
  private ifvg(i: number, atr: number): Signal | undefined {
    if (i < 4) {
      return;
    }
    const r = this.bars[i]!;
    const before = this.bars[i - 2]!;
    if (r.low - before.high > atr * 0.1 && this.list('ib').length < 40) {
      this.push('ib', r.low, before.high, true, i - 1);
    }
    if (before.low - r.high > atr * 0.1 && this.list('is').length < 40) {
      this.push('is', before.low, r.high, false, i - 1);
    }
    let result: Signal | undefined;
    for (const key of ['ib', 'is']) {
      for (const block of [...this.list(key)].reverse()) {
        if (block.used) {
          continue;
        }
        if (i - block.bar > 80) {
          block.used = true;
          continue;
        }
        if (
          !result &&
          i - block.bar > 1 &&
          (block.buy ? r.close < block.bottom : r.close > block.top)
        ) {
          result = this.from(block, 0, !block.buy, i);
          block.used = true;
          break;
        }
      }
    }
    this.trim('ib', 30);
    this.trim('is', 30);

    return result;
  }
  private crt(i: number, atr: number, up: boolean, down: boolean): Signal | undefined {
    if (i < 3) {
      return;
    }
    for (const buy of [true, false]) {
      const pivot = buy ? this.highBar : this.lowBar;
      if (!(buy ? up : down) || pivot <= 0 || this.list('crt').length >= 25) {
        continue;
      }
      let start = pivot;
      for (let j = pivot; j >= Math.max(0, pivot - 8); j--) {
        if (buy ? this.bear(j) : this.bull(j)) {
          start = j;
          break;
        }
      }
      this.push(
        'crt',
        this.bars[start]!.high,
        this.bars[start]!.low,
        buy,
        i,
        this.bars[Math.max(0, i - 3)]!.time,
      );
    }
    const r = this.bars[i]!;
    let result: Signal | undefined;
    for (const b of [...this.list('crt')].reverse()) {
      if (b.used) {
        continue;
      }
      const age = i - b.bar;
      if (age > this.n('retestBars')) {
        b.used = true;
        continue;
      }
      if (age <= 1) {
        continue;
      }
      const ok = b.buy
        ? r.low <= b.top + atr * 0.3 &&
          r.low >= b.bottom - atr * 0.3 &&
          r.close > b.bottom
        : r.high >= b.bottom - atr * 0.3 &&
          r.high <= b.top + atr * 0.3 &&
          r.close < b.top;
      if (ok) {
        result = this.from(b, 1, b.buy, i);
        b.used = true;
        break;
      }
    }
    this.trim('crt', 20);

    return result;
  }
  private killzone(i: number) {
    const hour = Math.floor(this.session(i).minute / 60);

    return (
      (hour >= 2 && hour <= 5) || (hour >= 7 && hour <= 10) || hour >= 20 || hour === 0
    );
  }
  private ob(i: number, atr: number, id = 2): Signal | undefined {
    if (
      i < this.n('obSearchDepth') + (id === 10 ? 3 : 2) ||
      (id === 10 && !this.killzone(i))
    ) {
      return;
    }
    if (this.body(i) < atr * (id === 10 ? 0.8 : 1) || (!this.bull(i) && !this.bear(i))) {
      return;
    }
    const buy = this.bull(i);
    for (let j = i - 1; j >= Math.max(0, i - this.n('obSearchDepth')); j--) {
      if (
        (id === 10 && !this.killzone(j)) ||
        !(buy ? this.bear(j) : this.bull(j)) ||
        this.body(j) <= this.tickSize ||
        this.body(j) / Math.max(this.tickSize, this.range(j)) < this.n('minBodyRatio')
      ) {
        continue;
      }

      return this.signal(
        id,
        buy,
        i,
        j,
        this.hi(j),
        this.lo(j),
        id === 2 && this.body(i) >= 1.5 * atr ? 1.3 : 1,
      );
    }
  }
  private flip(i: number, atr: number, id: number, key: string): Signal | undefined {
    if (i < this.n('obSearchDepth') + (id === 7 ? 3 : 2)) {
      return;
    }
    if (this.body(i) >= atr * 0.8 && (this.bull(i) || this.bear(i))) {
      const buy = this.bull(i);
      for (let j = i - 1; j >= Math.max(0, i - this.n('obSearchDepth')); j--) {
        if (
          !(buy ? this.bear(j) : this.bull(j)) ||
          (id === 7 &&
            this.body(j) / Math.max(this.tickSize, this.range(j)) <
              this.n('minBodyRatio') * 0.7)
        ) {
          continue;
        }
        this.push(key, this.hi(j), this.lo(j), buy, j);
        break;
      }
    }
    const r = this.bars[i]!;
    let result: Signal | undefined;
    for (const b of [...this.list(key)].reverse()) {
      if (b.used) {
        continue;
      }
      if (i - b.bar > 500) {
        b.used = true;
        continue;
      }
      if (!b.flipped) {
        if (b.buy ? r.close < b.bottom : r.close > b.top) {
          b.flipped = true;
        }
        continue;
      }
      const buy = !b.buy;
      const ok = buy
        ? r.low <= b.top && (id === 3 ? r.close >= b.bottom : r.close > b.bottom)
        : r.high >= b.bottom && (id === 3 ? r.close <= b.top : r.close < b.top);
      if (ok) {
        result = this.from(b, id, buy, i);
        b.used = true;
        break;
      }
    }
    this.trim(key, 60);

    return result;
  }
  private propulsion(i: number, atr: number): Signal | undefined {
    if (i < this.n('obSearchDepth') + 3) {
      return;
    }
    const r = this.bars[i]!;
    const p = this.bars[i - 2]!;
    const buy = r.low > p.high;
    const sell = r.high < p.low;
    if ((!buy && !sell) || this.body(i) < atr || !(buy ? this.bull(i) : this.bear(i))) {
      return;
    }
    const hi = buy ? r.low : p.low;
    const lo = buy ? p.high : r.high;
    for (let j = i - 1; j >= Math.max(0, i - this.n('obSearchDepth')); j--) {
      if (buy ? this.bear(j) : this.bull(j)) {
        const top = Math.max(hi, this.hi(j));
        const bottom = Math.min(lo, this.lo(j));
        if (bottom < top) {
          return this.signal(4, buy, i, j, top, bottom);
        }
      }
    }
  }
  private vacuum(i: number, atr: number): Signal | undefined {
    if (i < 3) {
      return;
    }
    const r = this.bars[i]!;
    const p = this.bars[i - 2]!;
    if (r.low - p.high >= atr) {
      return this.signal(5, true, i, i - 2, r.low, p.high);
    }
    if (p.low - r.high >= atr) {
      return this.signal(5, false, i, i - 2, p.low, r.high);
    }
  }
  private unicorn(
    i: number,
    atr: number,
    up: boolean,
    down: boolean,
  ): Signal | undefined {
    if (i < 4) {
      return;
    }
    for (const buy of [true, false]) {
      const pivot = buy ? this.swingHigh : this.swingLow;
      if (!(buy ? up : down) || pivot <= 0) {
        continue;
      }
      for (let j = i; j >= Math.max(2, i - 4); j--) {
        const hi = buy ? this.bars[j]!.low : this.bars[j - 2]!.low;
        const lo = buy ? this.bars[j - 2]!.high : this.bars[j]!.high;
        if (hi > lo && Math.abs((hi + lo) * 0.5 - pivot) <= atr * 1.5) {
          return this.signal(6, buy, i, j - 2, hi, lo);
        }
      }
    }
  }
  private fvg(i: number, atr: number): Signal | undefined {
    if (i < 5) {
      return;
    }
    const p = this.bars[i - 1]!;
    const before = this.bars[i - 3]!;
    const r = this.bars[i]!;
    if (p.low - before.high > atr * 0.2) {
      this.push('gap', p.low, before.high, true, i - 2);
    }
    if (before.low - p.high > atr * 0.2) {
      this.push('gap', before.low, p.high, false, i - 2);
    }
    let result: Signal | undefined;
    for (const b of [...this.list('gap')].reverse()) {
      if (b.used) {
        continue;
      }
      const age = i - b.bar;
      if (age > 40) {
        b.used = true;
        continue;
      }
      if (age <= 1) {
        continue;
      }
      if (
        b.buy
          ? r.low <= b.top && r.close > b.bottom && this.bull(i)
          : r.high >= b.bottom && r.close < b.top && this.bear(i)
      ) {
        result = this.from(b, 8, b.buy, i);
        b.used = true;
        break;
      }
    }
    this.trim('gap', 70);

    return result;
  }
  private bpr(i: number, atr: number): Signal | undefined {
    if (i < 5) {
      return;
    }
    const p = this.bars[i - 1]!;
    const before = this.bars[i - 3]!;
    const r = this.bars[i]!;
    if (p.low > before.high) {
      this.push('bpr', p.low, before.high, true, i - 2);
    }
    if (p.high < before.low) {
      this.push('bpr', before.low, p.high, false, i - 2);
    }
    const a = this.list('bpr');
    let result: Signal | undefined;
    for (let k = a.length - 1; k >= Math.max(0, a.length - 20) && !result; k--) {
      const b = a[k]!;
      if (b.used) {
        continue;
      }
      if (i - b.bar > 25) {
        b.used = true;
        continue;
      }
      for (let j = k - 2; j >= Math.max(0, k - 16); j--) {
        const other = a[j]!;
        if (other.used || other.buy === b.buy) {
          continue;
        }
        const top = Math.min(b.top, other.top);
        const bottom = Math.max(b.bottom, other.bottom);
        if (top <= bottom) {
          continue;
        }
        if (
          b.buy
            ? r.low <= top + atr * 0.3 && r.close > bottom
            : r.high >= bottom - atr * 0.3 && r.close < top
        ) {
          result = this.signal(9, b.buy, i, other.bar, top, bottom);
          other.used = b.used = true;
          break;
        }
      }
    }
    this.trim('bpr', 100);

    return result;
  }
  private ce(i: number, atr: number): Signal | undefined {
    if (i < 6) {
      return;
    }
    const r = this.bars[i]!;
    for (let j = i - 3; j >= Math.max(2, i - 20); j--) {
      let hi = this.bars[j]!.low;
      let lo = this.bars[j - 2]!.high;
      let mid = (hi + lo) * 0.5;
      if (
        hi > lo &&
        hi - lo >= atr * 0.2 &&
        r.low <= mid + atr * 0.15 &&
        r.low >= lo - atr * 0.15 &&
        r.close > mid &&
        this.bull(i)
      ) {
        return this.signal(11, true, i, j, hi, mid - atr * 0.1);
      }
      hi = this.bars[j - 2]!.low;
      lo = this.bars[j]!.high;
      mid = (hi + lo) * 0.5;
      if (
        hi > lo &&
        hi - lo >= atr * 0.2 &&
        r.high >= mid - atr * 0.15 &&
        r.high <= hi + atr * 0.15 &&
        r.close < mid &&
        this.bear(i)
      ) {
        return this.signal(11, false, i, j, mid + atr * 0.1, lo);
      }
    }
  }
  private extremes(i: number) {
    let hi = 0;
    let lo = Infinity;
    let ih = -1;
    let il = -1;
    for (let j = i - 2; j >= Math.max(0, i - this.n('swingLookback')); j--) {
      const h = this.pivot(j, this.n('pivotLen'), true);
      const l = this.pivot(j, this.n('pivotLen'), false);
      if (h > hi) {
        hi = h;
        ih = j;
      }
      if (l > 0 && l < lo) {
        lo = l;
        il = j;
      }
    }

    return { hi, lo, ih, il };
  }
  private sfp(i: number, atr: number): Signal | undefined {
    if (i < this.n('swingLookback') + 2) {
      return;
    }
    const { hi, lo, il } = this.extremes(i);
    const r = this.bars[i]!;
    const uw = r.high - Math.max(r.open, r.close);
    const lw = Math.min(r.open, r.close) - r.low;
    const body = this.body(i);
    if (
      hi > 0 &&
      r.high > hi &&
      r.close < hi &&
      r.open < hi &&
      uw > body * 0.5 &&
      uw > atr * 0.2
    ) {
      return this.signal(
        12,
        false,
        i,
        i,
        r.high,
        Math.max(r.open, r.close),
        uw > atr * 0.5 ? 1.3 : 1,
      );
    }
    if (
      il >= 0 &&
      r.low < lo &&
      r.close > lo &&
      r.open > lo &&
      lw > body * 0.5 &&
      lw > atr * 0.2
    ) {
      return this.signal(
        12,
        true,
        i,
        i,
        Math.min(r.open, r.close),
        r.low,
        lw > atr * 0.5 ? 1.3 : 1,
      );
    }
  }
  private rejection(i: number, atr: number): Signal | undefined {
    if (i < this.n('swingLookback') + 2 || this.range(i) < atr * 0.5) {
      return;
    }
    let hi = 0;
    let lo = Infinity;
    for (let j = i - 1; j >= Math.max(0, i - this.n('swingLookback')); j--) {
      hi = Math.max(hi, this.bars[j]!.high);
      lo = Math.min(lo, this.bars[j]!.low);
    }
    const r = this.bars[i]!;
    const uw = r.high - Math.max(r.open, r.close);
    const lw = Math.min(r.open, r.close) - r.low;
    const body = this.body(i);
    const range = this.range(i);
    if (uw > range * 0.5 && uw > body * 1.5 && r.high >= hi - atr * 0.3) {
      return this.signal(
        13,
        false,
        i,
        i,
        r.high,
        Math.max(r.open, r.close),
        uw > range * 0.65 ? 1.2 : 1,
      );
    }
    if (lw > range * 0.5 && lw > body * 1.5 && r.low <= lo + atr * 0.3) {
      return this.signal(
        13,
        true,
        i,
        i,
        Math.min(r.open, r.close),
        r.low,
        lw > range * 0.65 ? 1.2 : 1,
      );
    }
  }
  private supplyDemand(i: number, atr: number): Signal | undefined {
    if (i < 6) {
      return;
    }
    const r = this.bars[i]!;
    if (this.body(i) >= atr * 0.8 && (this.bull(i) || this.bear(i))) {
      for (let j = i - 1; j >= Math.max(0, i - 5); j--) {
        if (this.body(j) < atr * 0.3) {
          this.push('sd', this.bars[j]!.high, this.bars[j]!.low, this.bear(i), j);
          break;
        }
      }
    }
    let result: Signal | undefined;
    for (const b of [...this.list('sd')].reverse()) {
      if (b.used) {
        continue;
      }
      if (i - b.bar > 200) {
        b.used = true;
        continue;
      }
      if (!b.flipped) {
        if (!b.buy && r.close < b.bottom) {
          b.flipped = true;
          b.buy = true;
        }
        if (b.buy && r.close > b.top) {
          b.flipped = true;
          b.buy = false;
        }
        continue;
      }
      const buy = !b.buy;
      if (
        buy ? r.low <= b.top && r.close > b.bottom : r.high >= b.bottom && r.close < b.top
      ) {
        result = this.from(b, 14, buy, i);
        b.used = true;
        break;
      }
    }
    this.trim('sd', 80);

    return result;
  }
  private wyckoff(i: number, atr: number): Signal | undefined {
    if (i < 25) {
      return;
    }
    const start = Math.max(0, i - 20);
    let hi = 0;
    let lo = Infinity;
    for (let j = start; j < i - 2; j++) {
      hi = Math.max(hi, this.bars[j]!.high);
      lo = Math.min(lo, this.bars[j]!.low);
    }
    const range = hi - lo;
    if (range < atr * 2 || range > atr * 8) {
      return;
    }
    const r = this.bars[i]!;
    let depth = lo - r.low;
    if (
      r.low < lo &&
      r.close > lo &&
      r.close < hi &&
      depth > atr * 0.1 &&
      depth < atr * 1.5
    ) {
      return this.signal(
        15,
        true,
        i,
        start,
        lo + range * 0.15,
        r.low,
        depth > atr * 0.3 && this.bull(i) ? 1.3 : 1,
      );
    }
    depth = r.high - hi;
    if (
      r.high > hi &&
      r.close < hi &&
      r.close > lo &&
      depth > atr * 0.1 &&
      depth < atr * 1.5
    ) {
      return this.signal(
        15,
        false,
        i,
        start,
        r.high,
        hi - range * 0.15,
        depth > atr * 0.3 && this.bear(i) ? 1.3 : 1,
      );
    }
  }
  private mss(i: number, atr: number): Signal | undefined {
    if (i < this.n('swingLookback') + 5) {
      return;
    }
    const { hi, lo, ih, il } = this.extremes(i);
    const r = this.bars[i]!;
    if (il > 0 && this.bull(i) && this.body(i) > atr && r.close > lo) {
      for (let j = i - 1; j >= Math.max(il + 1, i - 8); j--) {
        if (this.bars[j]!.low < lo) {
          return this.signal(
            16,
            true,
            i,
            il,
            lo + atr * 0.3,
            lo - atr * 0.3,
            this.body(i) > atr * 1.5 ? 1.3 : 1,
          );
        }
      }
    }
    if (ih > 0 && this.bear(i) && this.body(i) > atr && r.close < hi) {
      for (let j = i - 1; j >= Math.max(ih + 1, i - 8); j--) {
        if (this.bars[j]!.high > hi) {
          return this.signal(
            16,
            false,
            i,
            ih,
            hi + atr * 0.3,
            hi - atr * 0.3,
            this.body(i) > atr * 1.5 ? 1.3 : 1,
          );
        }
      }
    }
  }
  private structure(i: number) {
    const span = this.n('bosSwingLen');
    const p = i - span;
    const hi = this.pivot(p, span, true);
    const lo = this.pivot(p, span, false);
    if (hi > 0) {
      this.swingHigh = hi;
      this.highBar = p;
      this.highReady = true;
    }
    if (lo > 0) {
      this.swingLow = lo;
      this.lowBar = p;
      this.lowReady = true;
    }
    const r = this.bars[i]!;
    const upper = this.values.bosBreakMode === 'Close' ? r.close : r.high;
    const lower = this.values.bosBreakMode === 'Close' ? r.close : r.low;
    const up = this.highReady && upper > this.swingHigh;
    const down = this.lowReady && lower < this.swingLow;
    if (up) {
      this.breaks.push({
        buy: true,
        change: this.trend < 0,
        price: this.swingHigh,
        start: this.bars[this.highBar]!.time,
        end: r.time,
      });
      this.trend = 1;
      this.highReady = false;
    }
    if (down) {
      this.breaks.push({
        buy: false,
        change: this.trend > 0,
        price: this.swingLow,
        start: this.bars[this.lowBar]!.time,
        end: r.time,
      });
      this.trend = -1;
      this.lowReady = false;
    }

    return { up, down };
  }
  private fuse(i: number): Fusion | undefined {
    const sides: Fusion[] = [true, false].map((buy) => ({
      buy,
      bar: i,
      count: 0,
      score: 0,
      top: 0,
      bottom: 0,
      entry: 0,
      high: 0,
      low: Infinity,
      start: Infinity,
      end: 0,
      names: '',
      active: false,
      mitigated: false,
      finish: 0,
      sl: 0,
      tp1: 0,
      tp2: 0,
      atr: 0,
      tp1hit: false,
      tp2hit: false,
      slhit: false,
      accepted: 0,
    }));
    const seen = [new Set<number>(), new Set<number>()];
    for (const s of this.pool) {
      const side = s.buy ? 0 : 1;
      if (seen[side]!.has(s.strategy) || s.weight <= 0) {
        continue;
      }
      seen[side]!.add(s.strategy);
      const f = sides[side]!;
      f.count++;
      f.score += s.weight;
      f.top += s.top * s.weight;
      f.bottom += s.bottom * s.weight;
      f.entry += s.entry * s.weight;
      f.high = Math.max(f.high, s.high);
      f.low = Math.min(f.low, s.low);
      f.start = Math.min(f.start, s.start);
      f.end = Math.max(f.end, s.end);
      f.names += (f.names ? '+' : '') + STRATEGIES[s.strategy];
    }
    const eligible = sides
      .filter((s) => s.count >= this.n('minQuality') && s.score > 0)
      .sort((a, b) => b.score - a.score);
    const f = eligible[0];
    if (!f) {
      return;
    }
    f.top /= f.score;
    f.bottom /= f.score;
    f.entry /= f.score;

    return f;
  }
  private active() {
    return this.zones.some((z) => z.active);
  }
  private gap(first: number, last: number, buy: boolean, atr: number) {
    for (let j = Math.max(2, first); j <= Math.min(last, this.at); j++) {
      if (
        (buy
          ? this.bars[j]!.low - this.bars[j - 2]!.high
          : this.bars[j - 2]!.low - this.bars[j]!.high) >
        atr * 0.1
      ) {
        return true;
      }
    }

    return false;
  }
  private accept(f: Fusion, i: number, atr: number) {
    const extra = Math.min(f.count - 3, 5);
    const shrink = Math.max(0.7, 1 - extra * 0.05);
    const base = f.buy ? f.bottom - atr * 0.2 : f.top + atr * 0.2;
    let distance = Math.abs(f.entry - base);
    if (distance < atr * 0.5) {
      distance = atr * this.n('slMultiplier');
    }
    distance *= shrink;
    const sign = f.buy ? 1 : -1;
    const extension = 1 + extra * 0.1;
    const round = (n: number) =>
      Number((Math.round(n / this.tickSize) * this.tickSize).toFixed(10));
    f.entry = round(f.entry);
    distance = Math.max(this.tickSize, distance);
    f.sl = round(f.entry - sign * distance);
    f.tp1 = round(
      f.entry +
        sign * Math.max(this.tickSize, distance * this.n('tpMultiplier1') * extension),
    );
    f.tp2 = round(
      f.entry +
        sign * Math.max(this.tickSize, distance * this.n('tpMultiplier2') * extension),
    );
    f.atr = atr;
    f.active = true;
    f.finish = f.accepted = this.bars[i]!.time;
    this.zones.push(f);
    if (f.buy) {
      this.lastBuy = i;
    } else {
      this.lastSell = i;
    }
  }
  private updateZones(i: number) {
    const r = this.bars[i]!;
    for (const z of this.zones) {
      if (!z.mitigated && (z.buy ? r.close < z.bottom : r.close > z.top)) {
        z.mitigated = true;
        z.finish = r.time;
      }
      if (!z.active) {
        continue;
      }
      const tp1 = z.buy ? r.high >= z.tp1 : r.low <= z.tp1;
      const tp2 = z.buy ? r.high >= z.tp2 : r.low <= z.tp2;
      const sl = z.buy
        ? Math.min(r.open, r.close) < z.sl
        : Math.max(r.open, r.close) > z.sl;
      if (tp1) {
        z.tp1hit = true;
      }
      if (tp2) {
        z.tp2hit = true;
        z.active = false;
        z.finish = r.time;
      } else if (sl) {
        z.slhit = true;
        z.active = false;
        z.finish = r.time;
      }
    }
  }
  private process(i: number, atr: number) {
    const { up, down } = this.structure(i);
    const r = this.bars[i]!;
    if (this.b('useSession')) {
      const minute = this.session(i).minute;
      const a = minuteOfDay(String(this.values.sessionStart));
      const b = minuteOfDay(String(this.values.sessionEnd));
      if (
        a < 0 ||
        b < 0 ||
        !(a <= b ? minute >= a && minute <= b : minute >= a || minute <= b)
      ) {
        this.updateZones(i);

        return;
      }
    }
    const signals = [
      this.ifvg(i, atr),
      this.crt(i, atr, up, down),
      this.ob(i, atr),
      this.flip(i, atr, 3, 'mit'),
      this.propulsion(i, atr),
      this.vacuum(i, atr),
      this.unicorn(i, atr, up, down),
      this.flip(i, atr, 7, 'brk'),
      this.fvg(i, atr),
      this.bpr(i, atr),
      this.ob(i, atr, 10),
      this.ce(i, atr),
      this.sfp(i, atr),
      this.rejection(i, atr),
      this.supplyDemand(i, atr),
      this.wyckoff(i, atr),
      this.mss(i, atr),
    ];
    this.pool = this.pool.filter((s) => i - s.bar <= this.n('confluenceWindow'));
    this.pool.push(...signals.filter((s): s is Signal => !!s && s.weight > 0));
    for (let k = this.pending.length - 1; k >= 0; k--) {
      const f = this.pending[k]!;
      if (
        this.gap(f.bar - this.n('fvgConfirmBars') - 1, i, f.buy, atr) &&
        !this.active()
      ) {
        this.accept(f, i, atr);
        this.pending.splice(k, 1);
      } else if (i - f.bar >= this.n('fvgConfirmBars')) {
        this.pending.splice(k, 1);
      }
    }
    const f = this.fuse(i);
    if (f && !this.active()) {
      const v = this.vwap[i]!;
      const direction =
        Math.min(r.open, r.close) > v ? 1 : Math.max(r.open, r.close) < v ? -1 : 0;
      const filter =
        (this.values.filterMode === 'VWAP' && (f.buy ? direction < 0 : direction > 0)) ||
        (this.values.bosMode === 'Filter' && (f.buy ? this.trend < 0 : this.trend > 0));
      const overlap =
        this.b('hideOverlap') &&
        this.zones.some(
          (z) => !z.mitigated && z.buy !== f.buy && f.top > z.bottom && f.bottom < z.top,
        );
      if (
        !filter &&
        !overlap &&
        (f.buy
          ? i - this.lastBuy >= this.n('cooldownBuy')
          : i - this.lastSell >= this.n('cooldownSell'))
      ) {
        this.pool = [];
        if (
          !this.b('requireFVGConfirm') ||
          this.gap(i - this.n('fvgConfirmBars') - 1, i, f.buy, atr)
        ) {
          this.accept(f, i, atr);
        } else {
          this.pending.push(f);
        }
      }
    }
    this.updateZones(i);
  }
  /** Append immutable closed candles. Caller rebuilds the engine for corrected history or settings. */
  append(bar: IctBar) {
    const i = this.bars.length;
    if (i && bar.time <= this.bars[i - 1]!.time) {
      return;
    }
    this.bars.push(bar);
    this.at = i;
    this.processed++;
    const previousClose = this.bars[i - 1]?.close ?? bar.close;
    const tr = Math.max(
      bar.high - bar.low,
      Math.abs(bar.high - previousClose),
      Math.abs(bar.low - previousClose),
    );
    const length = this.n('atrLength');
    this.tr.push(tr);
    this.trSum += tr;
    if (i >= length) {
      this.trSum -= this.tr[i - length]!;
    }
    this.atrs.push(this.trSum / Math.min(i + 1, length));
    const day = this.session(i).day;
    if (this.seconds < 86400 && day !== this.day) {
      this.day = day;
      this.pv = this.volume = 0;
    }
    const vol = bar.volume > 0 ? bar.volume : 1;
    this.pv += ((bar.high + bar.low + bar.close) / 3) * vol;
    this.volume += vol;
    this.vwap.push(this.pv / this.volume);
    const atr = this.atrs[i]!;
    if (i >= length + 1 && atr >= this.tickSize) {
      this.process(i, atr);
    }
  }
}

/** No strategy work on live ticks; append only newly closed source candles. */
export class FusionRuntime {
  engine: FusionEngine;
  readonly values: Values;
  readonly seconds: number;
  readonly tickSize: number;
  constructor(values: Values, seconds: number, tickSize: number) {
    this.values = values;
    this.seconds = seconds;
    this.tickSize = tickSize;
    this.engine = new FusionEngine(values, seconds, tickSize);
  }
  update(bars: readonly IctBar[], full = false) {
    const window = bars.slice(-Number(this.values.maxBars));
    const old = this.engine.bars;
    const last = old.at(-1);
    const previous = last && window.find((b) => b.time === last.time);
    let corrected = false;
    // Live REST refreshes also emit "full" events. Compare closed history before rebuilding;
    // a change to the forming candle must never rerun the strategies.
    if (full && old.length && window.length) {
      const offset = old.findIndex((bar) => bar.time === window[0]!.time);
      corrected = offset < 0;
      if (!corrected) {
        for (let i = 0; i < window.length && window[i]!.time <= last!.time; i++) {
          const a = old[offset + i];
          const b = window[i]!;
          if (
            !a ||
            a.time !== b.time ||
            a.open !== b.open ||
            a.high !== b.high ||
            a.low !== b.low ||
            a.close !== b.close ||
            a.volume !== b.volume
          ) {
            corrected = true;
            break;
          }
        }
      }
    }
    if (
      corrected ||
      old.length > 2 * Number(this.values.maxBars) ||
      (old.length &&
        (!window.length ||
          window[0]!.time < old[0]!.time ||
          !previous ||
          JSON.stringify(last) !== JSON.stringify(previous)))
    ) {
      this.engine = new FusionEngine(this.values, this.seconds, this.tickSize);
    }
    const end = this.engine.bars.at(-1)?.time ?? -Infinity;
    for (const bar of window) {
      if (bar.time > end) {
        this.engine.append(bar);
      }
    }

    return this.engine;
  }
}
