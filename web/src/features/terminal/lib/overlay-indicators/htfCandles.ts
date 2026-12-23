// HTF-candle portion of the supplied fadizeidan/LuxAlgo Pine. MPL-2.0.
import { clockParts, type IctBar } from '../ict/engine.ts';
import { aggregateIctBars, pineSeconds } from '../ict/security.ts';
import { emptyScene, type Scene } from './scene.ts';
import type { Values } from './settings.ts';
export type HtfSlot = { slot: number; tf: string; seconds: number; count: number };
export type HtfCandle = IctBar & {
  end: number;
  openTime: number;
  highTime: number;
  lowTime: number;
  closeTime: number;
};
export type HtfSet = HtfSlot & { candles: HtfCandle[] };
export function htfSlots(values: Values, chartSeconds: number): HtfSlot[] {
  const slots: HtfSlot[] = [];
  for (let slot = 1; slot <= 6; slot++) {
    const tf = String(values[`tf_htf${slot}`]);
    const seconds = pineSeconds(tf);
    if (
      values[`show_htf${slot}`] &&
      seconds > chartSeconds &&
      (seconds >= 86400 || seconds % chartSeconds === 0)
    ) {
      slots.push({ slot, tf, seconds, count: Number(values[`num_htf${slot}`]) });
    }
  }

  return slots.slice(0, Number(values.cfg_max_sets));
}

function localUtc(civil: number, zone: string) {
  let time = civil;
  for (let i = 0; i < 4; i++) {
    const p = clockParts(time, zone);
    const actual = p.date + p.minutes * 60;
    time += civil - actual;
  }

  return time;
}

export function nyDayWindow(time: number, minutes: number): [number, number] {
  const p = clockParts(time, 'America/New_York');
  let day = p.date;
  if (p.minutes < minutes) {
    day -= 86400;
  }

  return [
    localUtc(day + minutes * 60, 'America/New_York'),
    localUtc(day + 86400 + minutes * 60, 'America/New_York'),
  ];
}

function monthWindow(time: number): [number, number] {
  const p = clockParts(time, 'America/New_York');
  const civil = new Date((p.date + (p.minutes >= 17 * 60 ? 86400 : 0)) * 1000);
  const year = civil.getUTCFullYear();
  const month = civil.getUTCMonth();

  return [
    localUtc(Date.UTC(year, month, 1) / 1000 - 7 * 3600, 'America/New_York'),
    localUtc(Date.UTC(year, month + 1, 1) / 1000 - 7 * 3600, 'America/New_York'),
  ];
}

function nativeEnd(history: IctBar[], index: number, seconds: number) {
  const bar = history[index]!;
  const next = history[index + 1]?.time;

  return next != null && Math.abs(next - bar.time - seconds) <= 3600
    ? next
    : bar.time + seconds;
}

/** Finished native HTF bars are authoritative; the forming candle only sees
 * completed lower bars and the chart's already-truncated live/replay bars.
 * The future high/low/close of a fetched forming HTF candle are never used.
 */
export function buildHtfSet(
  slot: HtfSlot,
  history: IctBar[],
  lower: IctBar[],
  main: IctBar[],
  sourceSeconds: number,
  chartSeconds: number,
  cursor: number,
  values: Values,
): HtfSet {
  const monthly = /M$/.test(slot.tf) && !/^\d+$/.test(slot.tf);
  const custom = slot.seconds === 86400 && Boolean(values.cfg_use_custom_daily);
  const customMinutes =
    values.cfg_custom_daily === '8:30'
      ? 510
      : values.cfg_custom_daily === '9:30'
        ? 570
        : 0;
  const samples = [
    ...lower
      .filter((b) => b.time + sourceSeconds <= cursor)
      .map((b) => ({ bar: b, end: b.time + sourceSeconds })),
    ...main
      .filter((b) => b.time <= cursor)
      .map((b) => ({ bar: b, end: Math.min(cursor, b.time + chartSeconds) })),
  ].sort((a, b) => a.end - b.end);
  const candles: HtfCandle[] = [];
  const add = (bar: IctBar, end: number, parts: typeof samples) => {
    const closed = end <= cursor;
    if (closed) {
      candles.push({
        ...bar,
        end,
        openTime: bar.time,
        highTime: bar.time,
        lowTime: bar.time,
        closeTime: end,
      });

      return;
    }
    if (bar.time > cursor) {
      return;
    }
    const observed = parts.filter((p) => p.bar.time >= bar.time && p.bar.time < end);
    const candle: HtfCandle = {
      ...bar,
      high: bar.open,
      low: bar.open,
      close: bar.open,
      volume: 0,
      end,
      openTime: bar.time,
      highTime: bar.time,
      lowTime: bar.time,
      closeTime: bar.time,
    };
    for (const { bar: b, end: t } of observed) {
      if (b.high > candle.high) {
        candle.high = b.high;
        candle.highTime = b.time;
      }
      if (b.low < candle.low) {
        candle.low = b.low;
        candle.lowTime = b.time;
      }
      candle.close = b.close;
      candle.closeTime = t;
    }
    candles.push(candle);
  };
  if (monthly || custom) {
    const window = (time: number) =>
      monthly ? monthWindow(time) : nyDayWindow(time, customMinutes);
    const groups = new Map<number, { bar: IctBar; end: number }>();
    const source = monthly
      ? history.flatMap((b, i) =>
          b.time > cursor
            ? []
            : [
                {
                  bar:
                    nativeEnd(history, i, 86400) <= cursor
                      ? b
                      : { ...b, high: b.open, low: b.open, close: b.open, volume: 0 },
                  end: Math.min(cursor, nativeEnd(history, i, 86400)),
                },
              ],
        )
      : samples;
    for (const { bar: b } of source) {
      const [start, end] = window(b.time);
      let g = groups.get(start);
      if (!g) {
        g = { bar: { ...b, time: start }, end };
        groups.set(start, g);
      } else {
        g.bar.high = Math.max(g.bar.high, b.high);
        g.bar.low = Math.min(g.bar.low, b.low);
        g.bar.close = b.close;
        g.bar.volume += b.volume;
      }
    }
    for (const g of groups.values()) {
      if (g.end <= cursor) {
        add(g.bar, g.end, []);
      } else {
        const active = source.filter(
          (p) => p.bar.time >= g.bar.time && p.bar.time < g.end,
        );
        // Include safe historical portions of the active custom/monthly candle.
        const base = { ...g.bar };
        const parts = [...active, ...samples].sort((a, b) => a.end - b.end);
        add(base, g.end, parts);
      }
    }
  } else if (slot.seconds < 60 && !history.length) {
    for (const b of aggregateIctBars(
      main.filter((b) => b.time <= cursor),
      slot.seconds,
    )) {
      add(b, b.time + slot.seconds, samples);
    }
  } else {
    for (let i = 0; i < history.length; i++) {
      const b = history[i]!;
      add(b, nativeEnd(history, i, slot.seconds), samples);
    }
  }

  return { ...slot, candles: candles.sort((a, b) => a.time - b.time).slice(-slot.count) };
}

function timer(end: number, cursor: number) {
  const seconds = Math.max(0, Math.floor(end - cursor));
  if (!seconds) {
    return 'Closed';
  }
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;

  return `${h ? `${h}:` : ''}${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function tfName(slot: HtfSlot) {
  return /M$/.test(slot.tf)
    ? slot.tf
    : slot.seconds < 60
      ? `${slot.seconds}s`
      : slot.seconds < 3600
        ? `${slot.seconds / 60}m`
        : slot.seconds < 86400
          ? `${slot.seconds / 3600}H`
          : slot.tf;
}

export function htfScene(
  sets: HtfSet[],
  main: IctBar[],
  values: Values,
  cursor: number,
): Scene {
  const scene = emptyScene();
  if (!main.length) {
    return scene;
  }
  const n = (key: string) => Number(values[key]);
  const s = (key: string) => String(values[key]);
  const last = main.length - 1;
  const width = n('cfg_width') * 2;
  const space = n('cfg_buffer');
  let offset = n('cfg_offset');
  const all = sets.flatMap((set) => set.candles);
  const globalHigh = Math.max(...all.map((b) => b.high));
  const globalLow = Math.min(...all.map((b) => b.low));
  const logical = (time: number) => {
    let i = 0;
    while (i < main.length && main[i]!.time < time) {
      i++;
    }

    return Math.min(last, i);
  };
  sets.forEach((set, setIndex) => {
    if (!set.candles.length) {
      return;
    }
    const x = (index: number) => last + offset + index * (width + space);
    const high =
      s('cfg_label_alignment') === 'Align'
        ? globalHigh
        : Math.max(...set.candles.map((b) => b.high));
    const low =
      s('cfg_label_alignment') === 'Align'
        ? globalLow
        : Math.min(...set.candles.map((b) => b.low));
    if (values.cfg_fvg_show) {
      for (let i = 2; i < set.candles.length; i++) {
        const a = set.candles[i - 2]!;
        const b = set.candles[i]!;
        if (b.low > a.high && Math.min(b.open, b.close) > Math.max(a.open, a.close)) {
          scene.boxes.push({
            left: x(i - 2),
            right: x(i) + width,
            top: b.low,
            bottom: a.high,
            color: s('cfg_fvg_color'),
          });
        }
        if (b.high < a.low && Math.max(b.open, b.close) < Math.min(a.open, a.close)) {
          scene.boxes.push({
            left: x(i - 2),
            right: x(i) + width,
            top: a.low,
            bottom: b.high,
            color: s('cfg_fvg_color'),
          });
        }
      }
    }
    if (values.cfg_vi_show) {
      for (let i = 1; i < set.candles.length; i++) {
        const a = set.candles[i - 1]!;
        const b = set.candles[i]!;
        const aTop = Math.max(a.open, a.close);
        const aLow = Math.min(a.open, a.close);
        const bTop = Math.max(b.open, b.close);
        const bLow = Math.min(b.open, b.close);
        if (b.low < a.high && bLow > aTop) {
          scene.boxes.push({
            left: x(i - 1),
            right: x(i) + width,
            top: bLow,
            bottom: aTop,
            color: s('cfg_vi_color'),
          });
        }
        if (b.high > a.low && bTop < aLow) {
          scene.boxes.push({
            left: x(i - 1),
            right: x(i) + width,
            top: aLow,
            bottom: bTop,
            color: s('cfg_vi_color'),
          });
        }
      }
    }
    set.candles.forEach((bar, i) => {
      const bull = bar.close > bar.open;
      const stem = bull ? 'cfg_bull_' : 'cfg_bear_';
      const left = x(i);
      const center = left + width / 2;
      const top = Math.max(bar.open, bar.close);
      const bottom = Math.min(bar.open, bar.close);
      if (bar.high > top) {
        scene.lines.push({
          x1: center,
          x2: center,
          y1: bar.high,
          y2: top,
          color: s(stem + 'wick'),
          width: n('wickWidth'),
        });
      }
      if (bar.low < bottom) {
        scene.lines.push({
          x1: center,
          x2: center,
          y1: bottom,
          y2: bar.low,
          color: s(stem + 'wick'),
          width: n('wickWidth'),
        });
      }
      scene.boxes.push({
        left,
        right: left + width,
        top,
        bottom,
        color: s(stem + 'body'),
        border: s(stem + 'border'),
        width: n('borderWidth'),
      });
      if (values.cfg_daily_name) {
        const parts = clockParts(bar.time, 'America/New_York');
        const name =
          set.seconds === 86400
            ? new Intl.DateTimeFormat('en', {
                timeZone: 'America/New_York',
                weekday: 'short',
              })
                .format(bar.time * 1000)
                .slice(0, 1)
            : set.seconds < 3600
              ? String(parts.minutes % 60)
              : set.seconds < 86400
                ? String(Math.floor(parts.minutes / 60))
                : String(new Date(parts.date * 1000).getUTCMonth() + 1);
        scene.texts.push({
          x: center,
          y: bar.high,
          text: name,
          color: s('cfg_dow_color'),
          size: n('cfg_dow_size'),
          baseline: 'bottom',
          offsetY: -n('textOffsetY') - 2,
          offsetX: n('textOffsetX'),
        });
      }
    });
    const center = last + offset + (set.candles.length * (width + space) - space) / 2;
    for (const position of ['Top', 'Bottom']) {
      if (s('cfg_label_position') !== 'Both' && s('cfg_label_position') !== position) {
        continue;
      }
      const above = position === 'Top';
      const y = above ? high : low;
      const direction = above ? -1 : 1;
      const base = n('textOffsetY') * direction;
      let offsetY = base;
      if (values.cfg_htf_label_show) {
        scene.texts.push({
          x: center,
          y,
          text: tfName(set),
          color: s('cfg_htf_label_color'),
          size: n('cfg_htf_label_size'),
          baseline: above ? 'bottom' : 'top',
          offsetY,
          offsetX: n('textOffsetX'),
        });
        offsetY += direction * (n('cfg_htf_label_size') + 4);
      }
      if (values.cfg_htf_timer_show) {
        scene.texts.push({
          x: center,
          y,
          text: timer(set.candles.at(-1)!.end, cursor),
          color: s('cfg_htf_timer_color'),
          size: n('cfg_htf_timer_size'),
          baseline: above ? 'bottom' : 'top',
          offsetY,
          offsetX: n('textOffsetX'),
        });
      }
    }
    const traced =
      values.cfg_trace_show &&
      (values.cfg_trace_anchor === 'First Timeframe'
        ? setIndex === 0
        : setIndex === sets.length - 1);
    if (traced) {
      const bar = set.candles.at(-1)!;
      const right = x(set.candles.length - 1);
      for (const [key, price, time] of [
        ['o', bar.open, bar.openTime],
        ['c', bar.close, bar.closeTime],
        ['h', bar.high, bar.highTime],
        ['l', bar.low, bar.lowTime],
      ] as const) {
        scene.lines.push({
          x1: logical(time),
          x2: right,
          y1: price,
          y2: price,
          color: s(`cfg_trace_${key}_color`),
          width: n(`cfg_trace_${key}_size`),
          style: s(`cfg_trace_${key}_style`),
        });
        if (values.cfg_label_show) {
          scene.texts.push({
            x: right + width,
            y: price,
            text: String(Number(price.toFixed(6))),
            size: n('cfg_label_size'),
            color: s('cfg_label_color'),
            align: 'left',
            offsetX: n('textOffsetX'),
            offsetY: n('textOffsetY'),
          });
        }
      }
    }
    offset +=
      set.candles.length * width + (set.candles.length - 1) * space + n('cfg_htf_buffer');
  });

  return scene;
}
