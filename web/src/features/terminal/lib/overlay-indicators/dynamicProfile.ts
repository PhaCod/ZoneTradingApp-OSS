// Port of the user-supplied Dynamic Profile Key Levels Pine (adjacent source).
import { confirmedPivot, lowerBound, type IctBar } from '../ict/engine.ts';
import type { Values } from './settings.ts';
import { VolumeAccumulator } from './volume.ts';
export type Profile = {
  volumes: number[];
  ups: number[];
  smoothed: number[];
  bottom: number;
  step: number;
  total: number;
  maximum: number;
  upTotal: number;
  poc: number;
  vah: number;
  val: number;
  pocRow: number;
  vahRow: number;
  valRow: number;
  bars: number;
  left: number;
  updated: number;
  lowerBars: number;
  missingBars: number;
  valid: boolean;
};
export type Candidate = {
  row: number;
  kind: number;
  price: number;
  top: number;
  bottom: number;
  share: number;
  strength: number;
  upShare: number;
  matched?: boolean;
};
export type KeyLevel = Candidate & {
  born: number;
  lastSeen: number;
  side: number;
  lastSignal: number;
  breakBar: number;
  breakSide: number;
  touchSide: number;
  touches: number;
  active: boolean;
  touching: boolean;
  pendingTouch: boolean;
  pendingRetest: boolean;
  visible: boolean;
  ended?: number;
};
export type ProfileSignal = {
  index: number;
  price: number;
  bullish: boolean;
  priority: number;
  text: string;
};
export const isNode = (kind: number) => Math.abs(kind) === 1 || Math.abs(kind) === 3;
export const nodeName = (kind: number) =>
  ({
    0: 'POC',
    1: 'Peak',
    [-1]: 'Trough',
    2: 'VAH',
    [-2]: 'VAL',
    3: 'High Vol',
    [-3]: 'Low Vol',
  })[kind] ?? 'Node';
export function usesZone(kind: number, v: Values) {
  return (
    isNode(kind) &&
    v[kind === 1 ? 'peakMode' : kind === -1 ? 'troughMode' : 'rankedMode'] === 'Zones'
  );
}
export function preserveHistory(kind: number, v: Values) {
  return kind === 0
    ? v.pocMode === 'Historical'
    : Math.abs(kind) === 2
      ? v.valueAreaMode === 'Historical'
      : Boolean(v.keepHistory);
}
export function smoothRows(values: number[], radius: number) {
  const prefix = [0];
  for (const value of values) {
    prefix.push(prefix.at(-1)! + value);
  }

  return values.map((_, i) => {
    const first = Math.max(0, i - radius);
    const last = Math.min(values.length - 1, i + radius);

    return (prefix[last + 1]! - prefix[first]!) / (last - first + 1);
  });
}
export function nodeAt(values: number[], index: number, radius: number, peak: boolean) {
  if (!peak && (index === 0 || index === values.length - 1)) {
    return false;
  }
  const value = values[index]!;
  let contrast = false;
  for (
    let j = Math.max(0, index - radius);
    j <= Math.min(values.length - 1, index + radius);
    j++
  ) {
    if (j !== index) {
      const other = values[j]!;
      if ((peak ? other > value : other < value) || (other === value && j < index)) {
        return false;
      }
      contrast ||= peak ? other < value : other > value;
    }
  }

  return contrast;
}
export function buildProfile(
  bars: IctBar[],
  left: number,
  right: number,
  lower: IctBar[],
  lowerSeconds: number,
  chartSeconds: number,
  values: Values,
  tick: number,
): Profile {
  const count = Number(values.resolution);
  const selected = bars.slice(left, right + 1);
  let high = -Infinity;
  let bottom = Infinity;
  for (const b of selected) {
    high = Math.max(high, b.high);
    bottom = Math.min(bottom, b.low);
  }
  const samples: IctBar[] = [];
  let lowerBars = 0;
  let missingBars = 0;
  for (const bar of selected) {
    const a = lowerBound(lower, bar.time);
    const b = lowerBound(lower, bar.time + chartSeconds);
    const sub =
      Boolean(values.useLowerTimeframe) && lowerSeconds < chartSeconds
        ? lower
            .slice(a, b)
            .filter((v) => v.time + lowerSeconds <= bar.time + chartSeconds)
        : [];
    if (sub.some((v) => v.volume > 0)) {
      samples.push(...sub);
      lowerBars++;
    } else {
      samples.push(bar);
      if (!Number.isFinite(bar.volume)) {
        missingBars++;
      }
    }
  }
  for (const b of samples) {
    high = Math.max(high, b.high);
    bottom = Math.min(bottom, b.low);
  }
  const step = Math.max((high - bottom) / count, tick);
  const accumulator = new VolumeAccumulator(bottom, step, count);
  for (const b of samples) {
    const volume = Math.max(0, b.volume || 0);
    accumulator.add(
      b.low,
      b.high,
      volume,
      b.close > b.open ? volume : b.close < b.open ? 0 : volume * 0.5,
    );
  }
  // Avoid spreading rows into function arguments: large resolutions exceed
  // the JavaScript argument limit even when their arrays fit in memory.
  const { volumes, upVolumes: ups } = accumulator.rows();
  const total = volumes.reduce((a, b) => a + b, 0);
  const maximum = volumes.reduce((max, value) => Math.max(max, value), 0);
  const pocRow = volumes.indexOf(maximum);
  let lowerRow = pocRow;
  let upperRow = pocRow;
  let area = volumes[pocRow]!;
  const target = (total * Number(values.valueAreaPercent)) / 100;
  while (area < target && (lowerRow > 0 || upperRow < count - 1)) {
    const above = upperRow < count - 1 ? volumes[upperRow + 1]! : -1;
    const below = lowerRow > 0 ? volumes[lowerRow - 1]! : -1;
    if (above >= below && upperRow < count - 1) {
      area += volumes[++upperRow]!;
    } else {
      area += volumes[--lowerRow]!;
    }
  }

  return {
    volumes,
    ups,
    smoothed: smoothRows(volumes, Number(values.smoothing)),
    bottom,
    step,
    total,
    maximum,
    upTotal: ups.reduce((a, b) => a + b, 0),
    poc: bottom + (pocRow + 0.5) * step,
    vah: bottom + (upperRow + 1) * step,
    val: bottom + lowerRow * step,
    pocRow,
    vahRow: upperRow,
    valRow: lowerRow,
    bars: right - left + 1,
    left,
    updated: right,
    lowerBars,
    missingBars,
    valid: total > 0 && maximum > 0,
  };
}
export function findCandidates(data: Profile, v: Values): Candidate[] {
  if (!data.valid) {
    return [];
  }
  const result: Candidate[] = [];
  const n = (key: string) => Number(v[key]);
  const add = (row: number, kind: number) => {
    const zone = usesZone(kind, v);
    const radius = zone ? n('zoneRadius') : 0;
    const first = Math.max(0, row - radius);
    const last = Math.min(data.volumes.length - 1, row + radius);
    const price =
      kind === 2
        ? data.vah
        : kind === -2
          ? data.val
          : data.bottom + (row + 0.5) * data.step;
    let volume = 0;
    let up = 0;
    for (let i = first; i <= last; i++) {
      volume += data.volumes[i]!;
      up += data.ups[i]!;
    }
    result.push({
      row,
      kind,
      price,
      top: zone ? data.bottom + (last + 1) * data.step : price,
      bottom: zone ? data.bottom + first * data.step : price,
      share: (100 * volume) / data.total,
      strength: (100 * data.volumes[row]!) / data.maximum,
      upShare: volume > 0 ? (100 * up) / volume : 0,
    });
  };
  if (v.enablePoc && v.pocMode !== 'Developing') {
    add(data.pocRow, 0);
  }
  if (v.enableValueArea && v.valueAreaMode !== 'Developing') {
    add(data.vahRow, 2);
    add(data.valRow, -2);
  }
  const indices = data.volumes.map((_, i) => i);
  const smooth = [...indices].sort(
    (a, b) => data.smoothed[b]! - data.smoothed[a]! || a - b,
  );
  const ranked = [...indices].sort(
    (a, b) => data.volumes[b]! - data.volumes[a]! || a - b,
  );
  const included = (row: number) =>
    result.some((c) => c.row === row && Math.abs(c.kind) !== 2);
  const valid = (row: number) =>
    data.volumes[row]! > 0 &&
    (100 * data.volumes[row]!) / data.maximum >= n('minimumNodeVolume');
  const selections: [boolean, string, number[], number, boolean][] = [
    [Boolean(v.showPeaks), 'peakCount', smooth, 1, true],
    [Boolean(v.showTroughs), 'troughCount', [...smooth].reverse(), -1, false],
  ];
  for (const [enabled, count, order, kind, peak] of selections) {
    let selected = 0;
    if (!enabled) {
      continue;
    }
    const radius = Math.max(
      1,
      Math.round((indices.length * n(peak ? 'peakDetection' : 'troughDetection')) / 100),
    );
    for (const row of order) {
      if (
        selected < n(count) &&
        valid(row) &&
        !included(row) &&
        nodeAt(data.smoothed, row, radius, peak)
      ) {
        add(row, kind);
        selected++;
      }
    }
  }
  if (v.showRanked) {
    for (const [key, order, kind] of [
      ['highestRows', ranked, 3],
      ['lowestRows', [...ranked].reverse(), -3],
    ] as const) {
      let selected = 0;
      for (const row of order) {
        if (selected < n(key) && valid(row) && !included(row)) {
          add(row, kind);
          selected++;
        }
      }
    }
  }

  return result;
}
export class DynamicProfileRuntime {
  profile: Profile | null = null;
  levels: KeyLevel[] = [];
  signals: ProfileSignal[] = [];
  paths: { index: number; poc: number; vah: number; val: number }[] = [];
  atr = 0;
  relativeVolume: number | null = null;
  lastSignal = 'None';
  private count = 0;
  private first = 0;
  private lastSignature = '';
  private pivot = 0;
  readonly values: Values;
  readonly tick: number;
  constructor(values: Values, tick: number) {
    this.values = values;
    this.tick = tick;
  }
  update(
    all: IctBar[],
    lower: IctBar[],
    lowerSeconds: number,
    seconds: number,
    cursor: number,
    force = false,
  ) {
    const bars = all.filter((b) => b.time + seconds <= cursor);
    const signature = (b: IctBar | undefined) =>
      b ? `${b.time}:${b.open}:${b.high}:${b.low}:${b.close}:${b.volume}` : '';
    if (
      force ||
      bars.length < this.count ||
      bars[0]?.time !== this.first ||
      signature(bars[this.count - 1]) !== this.lastSignature
    ) {
      this.profile = null;
      this.levels = [];
      this.signals = [];
      this.paths = [];
      this.count = 0;
      this.pivot = 0;
      this.atr = 0;
      this.lastSignal = 'None';
    }
    const v = this.values;
    const n = (key: string) => Number(v[key]);
    const historyStart = Math.max(0, bars.length - n('calculationHistory'));
    const volumes = [0];
    for (const b of bars) {
      volumes.push(volumes.at(-1)! + Math.max(0, b.volume || 0));
    }
    for (let i = this.count; i < bars.length; i++) {
      const bar = bars[i]!;
      const previous = bars[i - 1];
      const tr = previous
        ? Math.max(
            bar.high - bar.low,
            Math.abs(bar.high - previous.close),
            Math.abs(bar.low - previous.close),
          )
        : bar.high - bar.low;
      this.atr = i === 0 ? tr : (this.atr * 13 + tr) / 14;
      const start = Math.max(0, i - n('volumeLength'));
      const mean = i > start ? (volumes[i]! - volumes[start]!) / (i - start) : 0;
      this.relativeVolume = mean > 0 ? bar.volume / mean : null;
      const volumePass =
        n('minimumRelativeVolume') === 0 ||
        (this.relativeVolume != null &&
          this.relativeVolume >= n('minimumRelativeVolume'));
      let bull = 0;
      let bear = 0;
      for (const item of this.levels) {
        if (!item.active || i <= item.born) {
          continue;
        }
        const touched = bar.high >= item.bottom && bar.low <= item.top;
        const side = bar.close > item.top ? 1 : bar.close < item.bottom ? -1 : 0;
        if (touched && !item.touching) {
          item.touches++;
          item.pendingTouch = true;
          item.touchSide = item.side;
        }
        const broke = item.side !== 0 && side !== 0 && side !== item.side;
        const retested =
          !broke &&
          item.pendingRetest &&
          i > item.breakBar &&
          i - item.breakBar <= n('retestWindow') &&
          touched &&
          side === item.breakSide;
        const rejected =
          !broke &&
          !retested &&
          item.pendingTouch &&
          item.touchSide !== 0 &&
          side === item.touchSide;
        const event = broke ? 3 : retested ? 2 : rejected ? 1 : 0;
        if (
          event &&
          (v.signalScope === 'All Levels' || isNode(item.kind)) &&
          volumePass &&
          i - item.lastSignal >= n('signalCooldown')
        ) {
          item.lastSignal = i;
          this.lastSignal = `${side === 1 ? 'Bullish' : 'Bearish'} ${event === 3 ? 'Break' : event === 2 ? 'Retest' : 'Rejection'} | ${nodeName(item.kind)}`;
          if (
            v.showSignals &&
            (event === 3 ? v.showBreaks : event === 2 ? v.showRetests : v.showRejections)
          ) {
            if (side === 1) {
              bull = Math.max(bull, event);
            } else {
              bear = Math.max(bear, event);
            }
          }
        }
        if (broke) {
          item.breakBar = i;
          item.breakSide = side;
          item.pendingRetest = !v.stopOnBreak;
        } else if (
          retested ||
          (item.pendingRetest && i - item.breakBar > n('retestWindow'))
        ) {
          item.pendingRetest = false;
        }
        if (broke || retested || (item.pendingTouch && side !== 0)) {
          item.pendingTouch = false;
        }
        if (side !== 0) {
          item.side = side;
        }
        item.touching = touched;
        if ((broke && v.stopOnBreak) || i - item.born >= n('expiryBars')) {
          item.active = false;
          item.ended = i;
        }
      }
      this.prune();
      const lb = n('pivotLength');
      const changed =
        confirmedPivot(bars, i, lb, true) != null ||
        confirmedPivot(bars, i, lb, false) != null;
      if (changed) {
        this.pivot = i - lb;
      }
      const windowStart = Math.max(
        0,
        i - n('lookback') + 1,
        v.profileMode === 'Dynamic' ? this.pivot : 0,
      );
      if (
        i >= historyStart &&
        i - windowStart + 1 >= 10 &&
        (!this.profile ||
          i % n('refreshBars') === 0 ||
          (v.profileMode === 'Dynamic' && changed))
      ) {
        this.profile = buildProfile(
          bars,
          windowStart,
          i,
          lower,
          lowerSeconds,
          seconds,
          v,
          this.tick,
        );
        this.sync(findCandidates(this.profile, v), this.profile.step, i, bar.close);
      }
      for (const [bullish, priority] of [
        [true, bull],
        [false, bear],
      ] as const) {
        if (priority) {
          const padding = Math.max(this.atr * 0.2, this.tick * 2);
          this.signals.push({
            index: i,
            price: bullish ? bar.low - padding : bar.high + padding,
            bullish,
            priority,
            text: priority === 3 ? 'BREAK' : priority === 2 ? 'RETEST' : 'REJECT',
          });
        }
      }
      if (this.signals.length > n('maxSignalLabels')) {
        this.signals = this.signals.slice(-n('maxSignalLabels'));
      }
      if (this.profile?.valid) {
        this.paths.push({
          index: i,
          poc: this.profile.poc,
          vah: this.profile.vah,
          val: this.profile.val,
        });
      }
    }
    this.count = bars.length;
    this.first = bars[0]?.time ?? 0;
    this.lastSignature = signature(bars.at(-1));
    this.selectVisible(all.at(-1)?.close ?? 0);
  }
  private prune() {
    this.levels = this.levels.filter(
      (item) => item.active || preserveHistory(item.kind, this.values),
    );
  }
  private sync(candidates: Candidate[], step: number, index: number, price: number) {
    const v = this.values;
    for (const candidate of candidates) {
      const tolerance = isNode(candidate.kind)
        ? Math.max(this.tick * 0.1, step * Number(v.matchTolerance))
        : this.tick * 0.1;
      let best: KeyLevel | undefined;
      let distance = Infinity;
      for (const level of this.levels) {
        const gap = Math.abs(level.price - candidate.price);
        if (
          level.active &&
          level.kind === candidate.kind &&
          level.lastSeen !== index &&
          gap <= tolerance &&
          gap < distance
        ) {
          best = level;
          distance = gap;
        }
      }
      if (best) {
        best.lastSeen = index;
        candidate.matched = true;
      }
    }
    for (const item of this.levels) {
      if (
        item.active &&
        item.lastSeen !== index &&
        (!v.keepOldActive || !isNode(item.kind))
      ) {
        item.active = false;
        item.ended = index;
      }
    }
    this.prune();
    for (const candidate of candidates) {
      if (candidate.matched) {
        continue;
      }
      if (
        v.preventOverlap &&
        isNode(candidate.kind) &&
        this.levels.some(
          (item) =>
            item.active &&
            (isNode(item.kind) || item.kind === 0) &&
            candidate.top >= item.bottom &&
            candidate.bottom <= item.top,
        )
      ) {
        continue;
      }
      while (this.levels.length >= Number(v.maxLevels)) {
        const stopped = this.levels.findIndex((l) => !l.active);
        this.levels.splice(stopped < 0 ? 0 : stopped, 1);
      }
      this.levels.push({
        ...candidate,
        born: index,
        lastSeen: index,
        side: price > candidate.top ? 1 : price < candidate.bottom ? -1 : 0,
        lastSignal: -100000,
        breakBar: -1,
        breakSide: 0,
        touchSide: 0,
        touches: 0,
        active: true,
        touching: false,
        pendingTouch: false,
        pendingRetest: false,
        visible: true,
      });
    }
  }
  private selectVisible(price: number) {
    const distance = (l: KeyLevel) => Math.max(l.bottom - price, price - l.top, 0);
    const nodes = this.levels
      .filter((l) => l.active && isNode(l.kind))
      .sort((a, b) => distance(a) - distance(b));
    for (const l of this.levels) {
      l.visible = l.active && !isNode(l.kind);
    }
    const families = new Set<number>();
    let shown = 0;
    for (const l of nodes) {
      const family = l.kind === 1 ? 0 : l.kind === -1 ? 1 : 2;
      if (!families.has(family)) {
        l.visible = true;
        families.add(family);
        shown++;
      }
    }
    for (const l of nodes) {
      if (!l.visible && shown < Number(this.values.maxVisibleNodes)) {
        l.visible = true;
        shown++;
      }
    }
  }
}
