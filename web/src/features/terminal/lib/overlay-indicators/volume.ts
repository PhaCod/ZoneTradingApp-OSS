/** Candle-range volume allocation, matching the supplied Dynamic Profile Pine.
 * MT5 volume is tick volume; this estimates its distribution across each range.
 */
export class VolumeAccumulator {
  private totals: number[];
  private ups: number[];
  readonly base: number;
  readonly step: number;
  readonly count: number;
  constructor(base: number, step: number, count: number) {
    this.base = base;
    this.step = step;
    this.count = count;
    this.totals = Array(count + 1).fill(0);
    this.ups = Array(count + 1).fill(0);
  }
  add(low: number, high: number, volume: number, upVolume = 0) {
    if (
      !(volume > 0) ||
      !(this.step > 0) ||
      high < this.base ||
      low > this.base + this.step * this.count
    ) {
      return;
    }
    const first = Math.max(
      0,
      Math.min(this.count - 1, Math.floor((low - this.base) / this.step)),
    );
    const last = Math.max(
      first,
      Math.min(this.count - 1, Math.floor((high - this.base) / this.step)),
    );
    const up = Math.max(0, Math.min(1, upVolume / volume));
    const range = (a: number, b: number, amount: number) => {
      this.totals[a]! += amount;
      this.totals[b + 1]! -= amount;
      this.ups[a]! += amount * up;
      this.ups[b + 1]! -= amount * up;
    };
    if (high <= low) {
      range(first, first, volume);

      return;
    }
    const span = high - low;
    if (first === last) {
      range(
        first,
        first,
        (volume *
          Math.max(
            0,
            Math.min(high, this.base + (first + 1) * this.step) -
              Math.max(low, this.base + first * this.step),
          )) /
          span,
      );

      return;
    }
    range(
      first,
      first,
      (volume *
        Math.max(
          0,
          Math.min(high, this.base + (first + 1) * this.step) - Math.max(low, this.base),
        )) /
        span,
    );
    range(
      last,
      last,
      (volume *
        Math.max(
          0,
          Math.min(high, this.base + this.count * this.step) -
            Math.max(low, this.base + last * this.step),
        )) /
        span,
    );
    if (last > first + 1) {
      range(first + 1, last - 1, (volume * this.step) / span);
    }
  }
  rows() {
    let total = 0;
    let up = 0;
    const volumes: number[] = [];
    const upVolumes: number[] = [];
    for (let i = 0; i < this.count; i++) {
      total += this.totals[i]!;
      up += this.ups[i]!;
      volumes.push(Math.max(0, total));
      upVolumes.push(Math.max(0, Math.min(total, up)));
    }

    return { volumes, upVolumes };
  }
}
