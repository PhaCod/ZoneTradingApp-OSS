import type { IctBar, IctScene } from './engine.ts';
export type IctVolumeRange = { from: number; to: number };
export function fvgVolumeRanges(
  scene: IctScene,
  bars: IctBar[],
  seconds: number,
  visible?: {
    from: number;
    to: number;
    height: number;
    priceY: (price: number) => number | null;
  },
): IctVolumeRange[] {
  const ranges = new Map<string, IctVolumeRange>();
  for (const box of scene.boxes) {
    const match = /^zone:(\d+)$/.exec(box.id);
    if (!match) {
      continue;
    }
    if (visible) {
      if (box.x2 < visible.from || box.x1 > visible.to) {
        continue;
      }
      const a = visible.priceY(box.top);
      const b = visible.priceY(box.bottom);
      if (
        a != null &&
        b != null &&
        (Math.max(a, b) <= 0 || Math.min(a, b) >= visible.height)
      ) {
        continue;
      }
    }
    const middle = bars[Number(match[1]) - 1];
    if (!middle) {
      continue;
    }
    const from = Math.floor(middle.time);
    const to = Math.floor(middle.time + seconds);
    ranges.set(`${from}:${to}`, { from, to });
  }

  return [...ranges.values()].sort((a, b) => b.from - a.from);
}
