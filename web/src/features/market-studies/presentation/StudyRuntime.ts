import type { Candle } from '../../../shared/types/market.ts';
import type { JsonObject } from '../../../shared/types/json.ts';
import type { Scene } from '../../terminal/lib/overlay-indicators/scene.ts';
import { closedBars } from '../calculations/series.ts';

const equalCandle = (a: Candle, b: Candle | undefined) =>
  !!b &&
  a.time === b.time &&
  a.open === b.open &&
  a.high === b.high &&
  a.low === b.low &&
  a.close === b.close &&
  a.volume === b.volume;

/** Live ticks repaint price; closed-only studies recalculate only when their inputs change. */
export class StudyRuntime {
  private previous: Candle[] = [];
  private signature = '';
  private scene: Scene | null = null;

  private build: (bars: readonly Candle[], inputs: JsonObject) => Scene;

  constructor(build: (bars: readonly Candle[], inputs: JsonObject) => Scene) {
    this.build = build;
  }

  calculate(
    bars: readonly Candle[],
    seconds: number,
    cursor: number,
    inputs: JsonObject,
  ): Scene {
    const closed = closedBars(bars, seconds, cursor);
    const signature = JSON.stringify(inputs);
    if (
      this.scene &&
      signature === this.signature &&
      closed.length === this.previous.length &&
      closed.every((bar, index) => equalCandle(bar, this.previous[index]))
    ) {
      return this.scene;
    }
    this.previous = closed;
    this.signature = signature;
    this.scene = this.build(closed, inputs);

    return this.scene;
  }
}
