import { describe, expect, it } from 'vitest';
import { fvgVolumeRanges } from '../../../../src/features/terminal/lib/ict/volumeRanges.ts';
import type {
  IctBar,
  IctScene,
} from '../../../../src/features/terminal/lib/ict/engine.ts';
const bars: IctBar[] = Array.from({ length: 8 }, (_, i) => ({
  time: 1700000000 + i * 300,
  open: 10,
  high: 12,
  low: 9,
  close: 11,
  volume: 100,
}));
const scene: IctScene = {
  emas: [],
  lines: [],
  boxes: [
    { id: 'zone:2', x1: 0, x2: 20, top: 12, bottom: 10, color: '#000000' },
    { id: 'zone:2:vp:0', x1: 0, x2: 20, top: 12, bottom: 10, color: '#000000' },
    { id: 'zone:5', x1: 3, x2: 20, top: 120, bottom: 100, color: '#000000' },
  ],
};
describe('FVG volume request bounds', () => {
  it("requests only each visible gap's middle formation candle, not the intervening history", () => {
    expect(fvgVolumeRanges(scene, bars, 300)).toEqual([
      { from: bars[4]!.time, to: bars[4]!.time + 300 },
      { from: bars[1]!.time, to: bars[1]!.time + 300 },
    ]);
  });
  it('skips off-screen price regions and gap extensions outside the viewport', () => {
    expect(
      fvgVolumeRanges(scene, bars, 300, {
        from: 0,
        to: 20,
        height: 100,
        priceY: (price) => 100 - price,
      }),
    ).toEqual([{ from: bars[1]!.time, to: bars[1]!.time + 300 }]);
    expect(
      fvgVolumeRanges(scene, bars, 300, {
        from: 30,
        to: 40,
        height: 100,
        priceY: (price) => price,
      }),
    ).toEqual([]);
  });
  it('never stretches a single formation candle across a closed weekend', () => {
    const weekend = [
      bars[0]!,
      bars[1]!,
      { ...bars[2]!, time: bars[1]!.time + 3 * 86400 },
    ];
    expect(
      fvgVolumeRanges({ ...scene, boxes: scene.boxes.slice(0, 1) }, weekend, 300)[0]!.to,
    ).toBe(bars[1]!.time + 300);
  });
});
