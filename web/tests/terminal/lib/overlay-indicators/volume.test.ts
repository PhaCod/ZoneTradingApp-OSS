import { describe, expect, it } from 'vitest';
import { VolumeAccumulator } from '../../../../src/features/terminal/lib/overlay-indicators/volume.ts';
describe('tick-volume allocation', () => {
  it('conserves volume and estimated up volume across full and partial rows', () => {
    const volume = new VolumeAccumulator(0, 1, 4);
    volume.add(0.5, 3.5, 120, 90);
    const rows = volume.rows();
    expect(rows.volumes).toEqual([20, 40, 40, 20]);
    expect(rows.upVolumes).toEqual([15, 30, 30, 15]);
  });
  it('clips volume to the gap rather than assigning out-of-range ticks to edge rows', () => {
    const volume = new VolumeAccumulator(10, 1, 2);
    volume.add(8, 14, 60);
    volume.add(1, 2, 500);
    volume.add(15, 16, 500);
    expect(volume.rows().volumes).toEqual([10, 10]);
  });
  it('handles a zero-range candle and never invents volume', () => {
    const volume = new VolumeAccumulator(0, 1, 3);
    volume.add(1.5, 1.5, 30, 15);
    volume.add(0, 3, 0);
    expect(volume.rows()).toEqual({ volumes: [0, 30, 0], upVolumes: [0, 15, 0] });
  });
});
