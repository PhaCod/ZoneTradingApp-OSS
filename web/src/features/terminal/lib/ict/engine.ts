import { profileColorWithOpacity } from '../profileOpacity.ts';
// Ported from ICT.pine supplied by the user. MPL-2.0: https://mozilla.org/MPL/2.0/
import { VolumeAccumulator } from '../overlay-indicators/volume.ts';
import { ICT_DEFAULT_INPUTS, type IctInputKey, type IctInputs } from './settings.ts';

export type IctBar = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};
export type IctLine = {
  id: string;
  styleKey?: string;
  x1: number;
  x2: number;
  y1: number;
  y2: number;
  color: string;
  width: number;
  style: string;
  text?: string;
  textColor?: string;
  textSize?: string;
  /** CSS pixels above the line (negative = below). */ offset?: number;
  textX?: number;
  textY?: number;
  textBg?: string;
};
export type IctBox = {
  id: string;
  styleKey?: string;
  x1: number;
  x2: number;
  top: number;
  bottom: number;
  color: string;
  text?: string;
  textColor?: string;
  textSize?: string;
};
type Level = IctLine & { high: boolean; swept: boolean };
type Period = { key: number; high: number; low: number; hi: number; lo: number };
type Session = {
  active: boolean;
  period?: Period;
  high?: Level;
  low?: Level;
  boxes: IctBox[];
};
type Zone = {
  left: number;
  created: number;
  invert?: number;
  top: number;
  bottom: number;
  dir: number;
  kind: number;
  profile: number[];
  total: number;
  poc: number;
  priorColor?: string;
};
type SmtPivot = { value: number; index: number; corr: number | null; corrIndex?: number };
export type IctState = {
  swing: Record<string, Level>;
  equal: IctLine[];
  eqPrev: Record<string, { value: number; index: number }>;
  periods: Record<string, Period>;
  htf: Record<string, Level>;
  sessions: Record<string, Session>;
  midnight: IctLine[];
  midnightStamp: number;
  nwog: (IctLine & { stamp: number })[];
  nwogStamp: number;
  zones: Zone[];
  smt: IctLine[];
  smtPrev: Record<string, SmtPivot>;
  pivots: Record<string, number>;
  emas: number[];
  emaPoints: { x: number; y: number }[][];
};
export type IctContext = {
  seconds: number;
  tickSize: number;
  exchangeZone: string;
  sessionZone?: string;
  sessionOpen?: number;
  minuteBars?: IctBar[];
  vpBars?: IctBar[];
  correlated?: IctBar[];
};
export type IctScene = {
  lines: IctLine[];
  boxes: IctBox[];
  emas: { points: { x: number; y: number }[]; color: string }[];
};
const DAY = 86400;
const formatters = new Map<string, Intl.DateTimeFormat>();
export function clockParts(time: number, zone: string) {
  let fmt = formatters.get(zone);
  if (!fmt) {
    try {
      fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        hourCycle: 'h23',
      });
    } catch {
      fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: 'UTC',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        hourCycle: 'h23',
      });
    }
    formatters.set(zone, fmt);
  }
  const p: Record<string, number> = {};
  for (const part of fmt.formatToParts(time * 1000)) {
    if (part.type !== 'literal') {
      p[part.type] = Number(part.value);
    }
  }
  const date = Date.UTC(p.year!, p.month! - 1, p.day!) / 1000;

  return {
    date,
    minutes: p.hour! * 60 + p.minute!,
    weekday: new Date(date * 1000).getUTCDay(),
  };
}
export function newIctState(): IctState {
  return {
    swing: {},
    equal: [],
    eqPrev: {},
    periods: {},
    htf: {},
    sessions: {},
    midnight: [],
    midnightStamp: 0,
    nwog: [],
    nwogStamp: 0,
    zones: [],
    smt: [],
    smtPrev: {},
    pivots: {},
    emas: [],
    emaPoints: [[], [], [], []],
  };
}
export function confirmedPivot(
  bars: IctBar[],
  index: number,
  lookback: number,
  high: boolean,
): number | null {
  const mid = index - lookback;
  if (mid < lookback) {
    return null;
  }
  const value = high ? bars[mid]!.high : bars[mid]!.low;
  for (let j = mid - lookback; j <= index; j++) {
    if (j === mid) {
      continue;
    }
    const other = high ? bars[j]!.high : bars[j]!.low;
    if (
      high
        ? j < mid
          ? other > value
          : other >= value
        : j < mid
          ? other < value
          : other <= value
    ) {
      return null;
    }
  }

  return value;
}
export function lowerBound(bars: IctBar[], time: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (bars[mid]!.time < time) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  return lo;
}

function inSession(time: number, hours: string, zone: string) {
  const parts = clockParts(time, zone);
  const match = /^(\d{2})(\d{2})-(\d{2})(\d{2})(?::([1-7]+))?$/.exec(hours);
  if (!match) {
    return false;
  }
  const start = Number(match[1]) * 60 + Number(match[2]);
  const end = Number(match[3]) * 60 + Number(match[4]);
  // Pine session days belong to the date on which an overnight session ends.
  const weekday =
    start > end && parts.minutes >= start ? (parts.weekday + 1) % 7 : parts.weekday;
  if (match[5] && !match[5].includes(String(weekday + 1))) {
    return false;
  }

  return (
    start === end ||
    (start < end
      ? parts.minutes >= start && parts.minutes < end
      : parts.minutes >= start || parts.minutes < end)
  );
}

export class IctEngine {
  readonly p: IctInputs;
  private smtSource?: IctBar[];
  private smtBarsByTime = new Map<number, IctBar>();
  readonly ctx: IctContext;
  constructor(inputs: Partial<IctInputs> = {}, ctx: IctContext) {
    this.ctx = ctx;
    this.p = { ...ICT_DEFAULT_INPUTS, ...inputs };
  }
  n(key: IctInputKey) {
    return Number(this.p[key]);
  }
  s(key: IctInputKey) {
    return String(this.p[key]);
  }
  b(key: IctInputKey) {
    return Boolean(this.p[key]);
  }
  line(
    id: string,
    index: number,
    price: number,
    extend: number,
    color: IctInputKey,
    style: IctInputKey,
    width: IctInputKey,
    text: IctInputKey,
    textColor: IctInputKey,
    size: IctInputKey,
    offset: IctInputKey,
  ): IctLine {
    return {
      id,
      x1: index,
      x2: index + extend,
      y1: price,
      y2: price,
      color: this.s(color),
      style: this.s(style),
      width: this.n(width),
      text: this.s(text),
      textColor: this.s(textColor),
      textSize: this.s(size),
      offset: this.n(offset),
    };
  }
  level(line: IctLine, high: boolean): Level {
    return { ...line, high, swept: false };
  }
  advance(level: Level, bar: IctBar, i: number, extend: number) {
    if (level.swept) {
      return;
    }
    if (level.high ? bar.high > level.y1 : bar.low < level.y1) {
      level.swept = true;
      level.x2 = i;
    } else {
      level.x2 = i + extend;
    }
  }
  seed(state: IctState, bars: IctBar[]) {
    if (!bars.length) {
      return;
    }
    const minutes = this.ctx.minuteBars ?? [];
    const end = lowerBound(minutes, Math.floor(bars[0]!.time / 60) * 60);
    const cutoff = bars.at(-1)!.time - this.n('nwogHistoryDays') * DAY;
    // Earlier M1 data supplies previous D/W/M extrema even on a short M1 chart.
    // Fifteen-minute batches keep opening boundaries at :00/:15/:30/:45 exact.
    const batchSize = (this.ctx.sessionOpen ?? 0) % 15 === 0 ? 900 : 60;
    let batch: IctBar | undefined;
    for (let j = 0; j < end; j++) {
      const minute = minutes[j]!;
      const bucket = Math.floor(minute.time / batchSize) * batchSize;
      if (batch?.time === bucket) {
        batch.high = Math.max(batch.high, minute.high);
        batch.low = Math.min(batch.low, minute.low);
        batch.close = minute.close;
      } else {
        if (batch) {
          this.periods(state, batch, 0);
        }
        batch = { ...minute, time: bucket };
      }
      if (
        this.ctx.seconds >= 60 &&
        this.ctx.seconds < DAY &&
        this.b('showNWOG') &&
        minute.time >= cutoff &&
        j > 0
      ) {
        this.weekendGap(state, minutes[j - 1]!, minute, 0);
      }
      if (
        this.ctx.seconds >= 60 &&
        this.ctx.seconds < DAY &&
        this.b('showMidnightOpen') &&
        minute.time % 3600 === 0 &&
        [4, 5].includes(new Date(minute.time * 1000).getUTCHours()) &&
        clockParts(minute.time, 'America/New_York').minutes === 0
      ) {
        state.midnight = [
          this.line(
            `mo:${minute.time}`,
            0,
            minute.open,
            this.n('midnightExtendBars'),
            'midnightOpenColor',
            'midnightOpenStyleOpt',
            'midnightOpenWidth',
            'midnightOpenText',
            'midnightOpenTextColor',
            'midnightOpenTextSizeOpt',
            'midnightOpenOffsetTicks',
          ),
        ];
        state.midnightStamp = minute.time;
      }
    }
    if (batch) {
      this.periods(state, batch, 0);
    }
  }
  private weekendGap(state: IctState, prev: IctBar, minute: IctBar, index: number) {
    if (
      minute.time - prev.time < DAY ||
      minute.time - prev.time >= 3 * DAY ||
      state.nwogStamp === minute.time
    ) {
      return;
    }
    if (
      clockParts(minute.time, 'America/New_York').weekday !== 0 ||
      clockParts(prev.time, 'America/New_York').weekday !== 5
    ) {
      return;
    }
    for (const high of [true, false]) {
      state.nwog.push({
        ...this.line(
          `nwog:${minute.time}:${high}`,
          index,
          high ? Math.max(prev.close, minute.open) : Math.min(prev.close, minute.open),
          this.n('nwogExtendBars'),
          high ? 'nwogHighColor' : 'nwogLowColor',
          'nwogLineStyleOpt',
          'nwogLineWidth',
          high ? 'nwogHighText' : 'nwogLowText',
          'nwogTextColor',
          'nwogTextSizeOpt',
          high ? 'nwogHighOffsetTicks' : 'nwogLowOffsetTicks',
        ),
        stamp: minute.time,
      });
    }
    state.nwogStamp = minute.time;
  }
  step(state: IctState, bars: IctBar[], i: number): void {
    const bar = bars[i]!;
    for (const high of [true, false]) {
      const side = high ? 'bsl' : 'ssl';
      const lb = this.n('liqPivotLookback');
      const value = confirmedPivot(bars, i, lb, high);
      if (value !== null && this.b('showSwingLines')) {
        state.swing[side] = this.level(
          this.line(
            side,
            i - lb,
            value,
            0,
            `${side}Color`,
            'swingLineStyleOpt',
            'swingLineWidth',
            `${side}Text`,
            `${side}TextColor`,
            `${side}TextSizeOpt`,
            `${side}OffsetTicks`,
          ),
          high,
        );
      }
      const swing = state.swing[side];
      if (swing) {
        this.advance(swing, bar, i, this.n('liqExtendBars'));
        if (swing.swept && this.b('deleteSweptSwing')) {
          delete state.swing[side];
        }
      }
      if (this.b('showEqhl')) {
        const eqlb = this.n('eqLookback');
        const eqval = confirmedPivot(bars, i, eqlb, high);
        const key = high ? 'eqh' : 'eql';
        const prev = state.eqPrev[key];
        if (eqval !== null) {
          if (
            prev &&
            Math.abs(eqval - prev.value) <= this.n('eqThreshold') * this.ctx.tickSize
          ) {
            const line = this.line(
              `${key}:${i}`,
              prev.index,
              (eqval + prev.value) / 2,
              0,
              `${key}Color`,
              'eqLineStyleOpt',
              'eqLineWidth',
              `${key}Text`,
              `${key}TextColor`,
              'eqTextSizeOpt',
              `${key}OffsetTicks`,
            );
            line.x2 = i + 10;
            state.equal.push(line);
            if (state.equal.length > 15) {
              state.equal.shift();
            }
          }
          state.eqPrev[key] = { value: eqval, index: i - eqlb };
        }
      }
    }
    this.periods(state, bar, i);
    this.sessions(state, bars, i);
    this.opens(state, bars, i);
    this.imbalances(state, bars, i);
    this.smt(state, bars, i);
    for (let k = 0; k < 4; k++) {
      const alpha = 2 / (this.n(`lenEMA${k + 1}` as IctInputKey) + 1);
      state.emas[k] =
        state.emas[k] == null
          ? bar.close
          : alpha * bar.close + (1 - alpha) * state.emas[k]!;
      if (this.b(`showEMA${k + 1}` as IctInputKey)) {
        state.emaPoints[k]!.push({ x: i, y: state.emas[k]! });
      }
    }
  }
  private periods(state: IctState, bar: IctBar, i: number) {
    const local = clockParts(bar.time, this.ctx.sessionZone ?? this.ctx.exchangeZone);
    const open = this.ctx.sessionOpen ?? 0;
    const day = local.date - (local.minutes < open ? DAY : 0) + (open >= 720 ? DAY : 0);
    const d = new Date(day * 1000);
    const week = day - ((d.getUTCDay() + 6) % 7) * DAY;
    const month = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
    for (const [kind, key, enabled, hi, lo] of [
      ['d', day, this.b('showPDH_L') && this.ctx.seconds < DAY, 'pdh', 'pdl'],
      ['w', week, this.b('showPWH_L') && this.ctx.seconds < 7 * DAY, 'pwh', 'pwl'],
      ['m', month, this.b('showPMH_L') && this.ctx.seconds < 30 * DAY, 'pmh', 'pml'],
    ] as const) {
      if (!enabled) {
        continue;
      }
      const prev = state.periods[kind];
      if (!prev || prev.key !== key) {
        if (prev) {
          for (const [name, high] of [
            [hi, true],
            [lo, false],
          ] as const) {
            state.htf[name] = this.level(
              this.line(
                name,
                high ? prev.hi : prev.lo,
                high ? prev.high : prev.low,
                0,
                `${name}Color`,
                'htfLineStyleOpt',
                'htfLineWidth',
                `${name}Text`,
                'htfTextColor',
                'htfTextSizeOpt',
                high ? 'htfHighOffsetTicks' : 'htfLowOffsetTicks',
              ),
              high,
            );
          }
        }
        state.periods[kind] = { key, high: bar.high, low: bar.low, hi: i, lo: i };
      } else {
        if (bar.high > prev.high) {
          prev.high = bar.high;
          prev.hi = i;
        }
        if (bar.low < prev.low) {
          prev.low = bar.low;
          prev.lo = i;
        }
      }
      for (const name of [hi, lo]) {
        if (state.htf[name]) {
          this.advance(state.htf[name]!, bar, i, this.n('htfExtendBars'));
        }
      }
    }
  }
  private sessions(state: IctState, bars: IctBar[], i: number) {
    if (this.ctx.seconds >= DAY) {
      return;
    }
    const bar = bars[i]!;
    const zone =
      this.s('sessTimezoneOpt') === 'Exchange'
        ? this.ctx.exchangeZone
        : this.s('sessTimezoneOpt');
    for (const [key, showLiq, showBg, maxHist] of [
      ['asia', 'showAsiaLiq', 'showAsiaBg', 'asiaMaxHist'],
      ['lon', 'showLonLiq', 'showLonBg', 'lonMaxHist'],
      ['ny', 'showNyLiq', 'showNyBg', 'nyMaxHist'],
    ] as const) {
      const session = (state.sessions[key] ??= { active: false, boxes: [] });
      const active = inSession(bar.time, this.s(`${key}Time`), zone);
      const start =
        active && (!session.active || (i > 0 && bar.time - bars[i - 1]!.time >= DAY));
      if (start) {
        session.period = { key: bar.time, high: bar.high, low: bar.low, hi: i, lo: i };
        if (this.b('showSessLiqLines') && this.b(showLiq)) {
          for (const high of [true, false]) {
            const line = this.level(
              this.line(
                `${key}:${high}`,
                i,
                high ? bar.high : bar.low,
                this.n('sessExtendBars'),
                `${key}Color`,
                'sessLineStyleOpt',
                'sessLineWidth',
                `${key}${high ? 'High' : 'Low'}Text`,
                'sessTextColor',
                'sessTextSizeOpt',
                high ? 'sessHighOffsetTicks' : 'sessLowOffsetTicks',
              ),
              high,
            );
            if (high) {
              session.high = line;
            } else {
              session.low = line;
            }
          }
        }
        if (this.b(showBg)) {
          session.boxes.push({
            id: `${key}:bg:${i}`,
            x1: i,
            x2: i,
            top: bar.high,
            bottom: bar.low,
            color: this.s(`${key}BgColor`),
          });
          if (session.boxes.length > this.n(maxHist)) {
            session.boxes.shift();
          }
        }
      } else if (active && session.period) {
        const p = session.period;
        if (bar.high > p.high) {
          p.high = bar.high;
          p.hi = i;
        }
        if (bar.low < p.low) {
          p.low = bar.low;
          p.lo = i;
        }
        if (session.high) {
          Object.assign(session.high, {
            x1: p.hi,
            x2: i + this.n('sessExtendBars'),
            y1: p.high,
            y2: p.high,
          });
        }
        if (session.low) {
          Object.assign(session.low, {
            x1: p.lo,
            x2: i + this.n('sessExtendBars'),
            y1: p.low,
            y2: p.low,
          });
        }
        const box = session.boxes.at(-1);
        if (box) {
          Object.assign(box, { x2: i, top: p.high, bottom: p.low });
        }
      } else if (!active) {
        if (session.high) {
          this.advance(session.high, bar, i, this.n('sessExtendBars'));
        }
        if (session.low) {
          this.advance(session.low, bar, i, this.n('sessExtendBars'));
        }
      }
      session.active = active;
    }
  }
  private opens(state: IctState, bars: IctBar[], i: number) {
    if (this.ctx.seconds < 60 || this.ctx.seconds >= DAY) {
      return;
    }
    const bar = bars[i]!;
    const end = bar.time + this.ctx.seconds;
    const minuteBars = this.ctx.minuteBars ?? [];
    const from = lowerBound(minuteBars, bar.time);
    const to = lowerBound(minuteBars, end);
    for (let j = from; j < to; j++) {
      const m = minuteBars[j]!;
      const potentialMidnight =
        m.time % 3600 === 0 && [4, 5].includes(new Date(m.time * 1000).getUTCHours());
      if (
        this.b('showMidnightOpen') &&
        potentialMidnight &&
        clockParts(m.time, 'America/New_York').minutes === 0 &&
        m.time !== state.midnightStamp
      ) {
        const prev = state.midnight.at(-1);
        if (prev) {
          prev.x2 = i;
        }
        state.midnight.push(
          this.line(
            `mo:${m.time}`,
            i,
            m.open,
            this.n('midnightExtendBars'),
            'midnightOpenColor',
            'midnightOpenStyleOpt',
            'midnightOpenWidth',
            'midnightOpenText',
            'midnightOpenTextColor',
            'midnightOpenTextSizeOpt',
            'midnightOpenOffsetTicks',
          ),
        );
        state.midnightStamp = m.time;
        if (state.midnight.length > this.n('midnightHistoryDays')) {
          state.midnight.shift();
        }
      }
      const prev = minuteBars[j - 1];
      if (this.b('showNWOG') && prev) {
        this.weekendGap(state, prev, m, i);
      }
    }
    const mo = state.midnight.at(-1);
    if (mo) {
      mo.x2 = i + this.n('midnightExtendBars');
    }
    // Use replay/chart time, rather than wall clock, for historical NWOG retention.
    state.nwog = state.nwog.filter(
      (line) => line.stamp >= bar.time - this.n('nwogHistoryDays') * DAY,
    );
    for (const line of state.nwog) {
      line.x2 = i + this.n('nwogExtendBars');
    }
  }
  private imbalances(state: IctState, bars: IctBar[], i: number) {
    const filter = this.s('minTfFilterOpt');
    const filterMins = filter === 'D' ? 1440 : Number(filter);
    if (filter !== 'Off' && this.ctx.seconds / 60 <= filterMins) {
      state.zones = [];

      return;
    }
    const bar = bars[i]!;
    const wick = this.s('signal_pref') === 'Wick';
    state.zones = state.zones.filter((z) => {
      const crossed =
        z.dir === 1
          ? (wick ? bar.low : bar.close) < z.bottom
          : (wick ? bar.high : bar.close) > z.top;
      if (!crossed) {
        return true;
      }
      if (z.kind === 1 || !this.b('showIfvg')) {
        return false;
      }
      z.priorColor = this.s(z.dir === 1 ? 'bullFvgColor' : 'bearFvgColor');
      z.kind = 1;
      z.dir *= -1;
      z.invert = i;

      return true;
    });
    if (i < 2 || (!this.b('showFvg') && !this.b('showIfvg'))) {
      return;
    }
    const prev = bars[i - 2]!;
    const bull = bar.low > prev.high;
    const bear = bar.high < prev.low;
    if (!bull && !bear) {
      return;
    }
    const top = bull ? bar.low : prev.low;
    const bottom = bull ? prev.high : bar.high;
    const size = (top - bottom) / this.ctx.tickSize;
    if (size < this.n('fvgMinSizeTicks') || size > this.n('fvgMaxSizeTicks')) {
      return;
    }
    const profile = Array<number>(this.n('vpBins')).fill(0);
    const binH = (top - bottom) / profile.length;
    if (
      this.b('enableFvgVp') &&
      top - bottom >= this.n('vpMinGapPoints') &&
      top - bottom <= this.n('vpMaxGapPoints')
    ) {
      const ltf = this.ctx.vpBars ?? [];
      const start = lowerBound(ltf, bars[i - 1]!.time);
      const end = lowerBound(ltf, bar.time);
      if (this.ctx.seconds < 900) {
        const volume = new VolumeAccumulator(bottom, binH, profile.length);
        for (let j = start; j < end; j++) {
          volume.add(ltf[j]!.low, ltf[j]!.high, ltf[j]!.volume);
        }
        if (start === end) {
          const middle = bars[i - 1]!;
          volume.add(middle.low, middle.high, middle.volume);
        }
        profile.splice(0, profile.length, ...volume.rows().volumes);
      } else {
        for (let k = 0; k < profile.length; k++) {
          for (let j = start; j < end; j++) {
            if (Math.abs(ltf[j]!.close - (bottom + binH * (k + 0.5))) <= binH) {
              profile[k]! += ltf[j]!.volume;
            }
          }
        }
      }
      // This uniform fallback is explicitly present in the original Pine script.
      if (Math.max(...profile) <= 0 && bars[i - 1]!.volume > 0) {
        profile.fill(bars[i - 1]!.volume / profile.length);
      }
    }
    state.zones.push({
      left: i - 2,
      created: i,
      top,
      bottom,
      dir: bull ? 1 : -1,
      kind: 0,
      profile,
      total: profile.reduce((a, b) => a + b, 0),
      poc: Math.max(...profile),
    });
    if (
      state.zones.length >
      Math.max(100, (this.n('maxBullFvgCount') + this.n('maxBearFvgCount')) * 5)
    ) {
      state.zones.shift();
    }
  }
  private smt(state: IctState, bars: IctBar[], i: number) {
    if (!this.b('showSmt') || !this.ctx.correlated?.length) {
      return;
    }
    const corr = this.ctx.correlated;
    const lb = Math.max(2, Math.min(30, Math.round(this.n('smtLookback'))));
    if (i < lb * 2) {
      return;
    }
    if (this.smtSource !== corr) {
      this.smtSource = corr;
      this.smtBarsByTime = new Map(corr.map((bar) => [bar.time, bar]));
    }
    // Use the chart's actual candle timestamps. A missing or stale comparison
    // candle must never be replaced by the previous available broker candle.
    const window: IctBar[] = [];
    for (let j = i - lb * 2; j <= i; j++) {
      const aligned = this.smtBarsByTime.get(bars[j]!.time);
      if (!aligned) {
        return;
      }
      window.push(aligned);
    }
    for (const high of [true, false]) {
      const key = high ? 'h' : 'l';
      const main = confirmedPivot(bars, i, lb, high);
      const inverse = this.b('smtInverse');
      const raw = confirmedPivot(window, lb * 2, lb, inverse ? !high : high);
      const comparison = raw === null ? null : inverse ? -raw : raw;
      if (this.s('smtPivotTiming') !== 'Same bar') {
        if (main !== null) {
          state.pivots[`main${key}`] = main;
          state.pivots[`mainIndex${key}`] = i - lb;
        }
        if (comparison !== null) {
          state.pivots[`corr${key}`] = comparison;
          state.pivots[`corrIndex${key}`] = i - lb;
        }
        const value = state.pivots[`main${key}`];
        const corrValue = state.pivots[`corr${key}`];
        const index = state.pivots[`mainIndex${key}`];
        const corrIndex = state.pivots[`corrIndex${key}`];
        const prior = state.smtPrev[key];
        if (
          value == null ||
          corrValue == null ||
          index == null ||
          corrIndex == null ||
          Math.abs(index - corrIndex) > lb
        ) {
          continue;
        }
        // Consume each confirmed swing once, waiting for its counterpart when
        // the two assets confirm on different candles within the lookback.
        if (prior && (index <= prior.index || corrIndex <= (prior.corrIndex ?? -1))) {
          continue;
        }
        if (prior?.corr != null) {
          const a = value - prior.value;
          const b = corrValue - prior.corr;
          const diverged = high
            ? (a > 0 && b <= 0) || (b > 0 && a <= 0)
            : (a < 0 && b >= 0) || (b < 0 && a >= 0);
          if (diverged) {
            const line = this.line(
              `smt:${key}:${i}`,
              prior.index,
              prior.value,
              0,
              'smtColor',
              'smtLineStyleOpt',
              'smtLineWidth',
              'smtText',
              'smtTextColor',
              'smtTextSizeOpt',
              'smtOffsetTicks',
            );
            Object.assign(line, {
              x2: index,
              y2: value,
              textX: (prior.index + index) / 2,
              textY: (prior.value + value) / 2,
            });
            state.smt.push(line);
            if (state.smt.length > this.n('maxSmtCount')) {
              state.smt.shift();
            }
          }
        }
        state.smtPrev[key] = { value, index, corr: corrValue, corrIndex };
        continue;
      }
      const prevMain = state.pivots[`main${key}`];
      const prevCorr = state.pivots[`corr${key}`];
      const mainValue = main ?? prevMain;
      const corrValue = comparison ?? prevCorr;
      const prior = state.smtPrev[key];
      if (
        mainValue != null &&
        corrValue != null &&
        mainValue !== prevMain &&
        corrValue !== prevCorr
      ) {
        if (
          prior?.corr != null &&
          (mainValue - prior.value) * (corrValue - prior.corr) < 0
        ) {
          const line = this.line(
            `smt:${key}:${i}`,
            prior.index,
            prior.value,
            0,
            'smtColor',
            'smtLineStyleOpt',
            'smtLineWidth',
            'smtText',
            'smtTextColor',
            'smtTextSizeOpt',
            'smtOffsetTicks',
          );
          Object.assign(line, {
            x2: i - lb,
            y2: mainValue,
            textX: (prior.index + i - lb) / 2,
            textY: (prior.value + mainValue) / 2,
          });
          state.smt.push(line);
          if (state.smt.length > this.n('maxSmtCount')) {
            state.smt.shift();
          }
        }
        state.smtPrev[key] = { value: mainValue, index: i - lb, corr: corrValue };
      } else if (
        mainValue != null &&
        prevMain != null &&
        (high ? mainValue > prevMain : mainValue < prevMain)
      ) {
        state.smtPrev[key] = { value: mainValue, index: i - lb, corr: null };
      }
      if (mainValue != null) {
        state.pivots[`main${key}`] = mainValue;
      }
      if (corrValue != null) {
        state.pivots[`corr${key}`] = corrValue;
      }
    }
  }
  scene(state: IctState, lastIndex: number): IctScene {
    const lines: IctLine[] = [
      ...Object.values(state.swing),
      ...state.equal,
      ...Object.values(state.htf),
      ...state.midnight,
      ...state.nwog,
      ...state.smt,
    ];
    const boxes: IctBox[] = [];
    for (const session of Object.values(state.sessions)) {
      if (session.high) {
        lines.push(session.high);
      }
      if (session.low) {
        lines.push(session.low);
      }
      boxes.push(...session.boxes);
    }
    const counts = { bull: 0, bear: 0 };
    for (const z of [...state.zones].reverse()) {
      const key = z.dir === 1 ? 'bull' : 'bear';
      if (
        !(z.kind === 0 ? this.b('showFvg') : this.b('showIfvg')) ||
        counts[key] >= this.n(key === 'bull' ? 'maxBullFvgCount' : 'maxBearFvgCount')
      ) {
        continue;
      }
      counts[key]++;
      const color = this.s(
        z.kind === 0
          ? z.dir === 1
            ? 'bullFvgColor'
            : 'bearFvgColor'
          : z.dir === 1
            ? 'bullIfvgColor'
            : 'bearIfvgColor',
      );
      let text = this.s(z.kind === 0 ? 'fvgText' : 'ifvgText');
      const volume = this.s('fvgVolTextMode') === 'Total Volume' ? z.total : z.poc;
      if (this.b('fvgShowVolAsText')) {
        text = volume > 0 ? volumeLabel(volume) : text || (z.kind === 0 ? 'FVG' : 'IFVG');
      }
      text += text ? ' '.repeat(this.n('fvgTextRightSpaces')) : '';
      const right = lastIndex + this.n('imbExtendBars');
      const id = `zone:${z.created}`;
      const styleKey = `${z.kind === 0 ? 'fvg' : 'ifvg'}${z.dir === 1 ? 'Bull' : 'Bear'}`;
      if (z.invert != null) {
        boxes.push({
          id: `${id}:old`,
          styleKey: `fvg${z.dir === 1 ? 'Bear' : 'Bull'}`,
          x1: z.left,
          x2: z.invert,
          top: z.top,
          bottom: z.bottom,
          color: z.priorColor ?? color,
        });
      }
      boxes.push({
        id,
        styleKey,
        x1: z.invert ?? z.left,
        x2: right,
        top: z.top,
        bottom: z.bottom,
        color,
        text,
        textColor: this.s('imbTextColor'),
        textSize: this.s('imbTextSizeOpt'),
      });
      if (this.b('showMidline')) {
        lines.push({
          id: `${id}:mid`,
          styleKey,
          x1: z.left,
          x2: right,
          y1: (z.top + z.bottom) / 2,
          y2: (z.top + z.bottom) / 2,
          color: this.s('midlineColor'),
          width: 1,
          style: '╌',
        });
      }
      const max = z.poc;
      const h = (z.top - z.bottom) / z.profile.length;
      if (this.b('enableFvgVp')) {
        z.profile.forEach((vol, k) => {
          if (max <= 0 || vol <= 0) {
            return;
          }
          boxes.push({
            id: `${id}:vp:${k}`,
            x1: z.left,
            x2: z.left + Math.round((vol / max) * Math.max(1, (right - z.left) * 0.4)),
            top: z.bottom + h * (k + 1),
            bottom: z.bottom + h * k,
            color: profileColorWithOpacity(color, this.n('vpOpacity')),
          });
        });
      }
      if (this.b('showPocLine') && this.b('enableFvgVp') && max > 0) {
        const y = z.bottom + (z.profile.indexOf(max) + 0.5) * h;
        lines.push({
          id: `${id}:poc`,
          styleKey,
          x1: z.left,
          x2: right,
          y1: y,
          y2: y,
          color: color.slice(0, 7),
          width: 1,
          style: '┈',
          text: ` ${volumeLabel(max)} `,
          textColor: '#ffffff',
          textBg: color.slice(0, 7),
          textSize: 'tiny',
          textX: right + this.n('vpLblExtendBars'),
        });
      }
    }

    // Canvas has no Pine 500-box limit. Dropping earlier boxes here could hide
    // whole FVGs whenever their volume rows increased, changing request bounds.
    return {
      lines: lines.slice(-500),
      boxes,
      emas: state.emaPoints.map((points, k) => ({
        points,
        color: this.s(`colEMA${k + 1}` as IctInputKey),
      })),
    };
  }
}
export function volumeLabel(value: number) {
  return value >= 1e9
    ? `${(value / 1e9).toFixed(2)}B`
    : value >= 1e6
      ? `${(value / 1e6).toFixed(2)}M`
      : value >= 1e3
        ? `${(value / 1e3).toFixed(2)}K`
        : String(Math.round(value * 100) / 100);
}
export function ictBias(bars: IctBar[]) {
  const last = bars.at(-1);
  if (!last || bars.length < 16) {
    return { text: 'No data', direction: 0 };
  }
  const previous = bars.slice(-16, -1);
  const high = Math.max(...previous.map((b) => b.high));
  const low = Math.min(...previous.map((b) => b.low));
  if (last.low < low && last.close >= low) {
    return { text: 'SSL Swept', direction: 1 };
  }
  if (last.high > high && last.close <= high) {
    return { text: 'BSL Swept', direction: -1 };
  }
  let ema = bars[0]!.close;
  for (let i = 1; i < bars.length; i++) {
    ema = (2 / 21) * bars[i]!.close + (19 / 21) * ema;
  }

  return {
    text: last.close > ema ? 'Bull Flow' : last.close < ema ? 'Bear Flow' : 'Balanced',
    direction: Math.sign(last.close - ema),
  };
}
