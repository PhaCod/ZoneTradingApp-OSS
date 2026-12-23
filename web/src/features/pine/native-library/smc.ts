import { FusionRuntime } from '../../terminal/lib/smc-fusion/engine.ts';
import { FUSION_FIELDS } from '../../terminal/lib/smc-fusion/settings.ts';
import type { Values } from '../../terminal/lib/overlay-indicators/settings.ts';
import { normalizeOverlay } from '../../terminal/lib/overlay-indicators/settings.ts';
import type { NativeContext } from '../compiler/native.ts';

const runtimes = new WeakMap<object, { signature: string; runtime: FusionRuntime }>();

/** Trusted project code only. No user functions, application stores or execution APIs. */
export function nativeSmc(values: unknown[], runtime: NativeContext) {
  let settings: Values = {};
  FUSION_FIELDS.forEach((field, index) => {
    const value = values[index];
    settings[field.key] =
      typeof value === typeof field.default &&
      ['string', 'number', 'boolean'].includes(typeof value)
        ? (value as string | number | boolean)
        : field.default;
  });
  settings = normalizeOverlay('SMC_FUSION', settings);
  const seconds = runtime.meta.tfSeconds || 60;
  const tick = runtime.meta.mintick || 0.01;
  const signature = JSON.stringify([settings, seconds, tick]);
  let cached = runtimes.get(runtime.site);
  if (!cached || cached.signature !== signature) {
    cached = { signature, runtime: new FusionRuntime(settings, seconds, tick) };
    runtimes.set(runtime.site, cached);
  }
  const end = runtime.confirmed ? runtime.bar + 1 : runtime.bar;
  const start = Math.max(0, end - Math.min(10000, Number(settings.maxBars) || 2000));
  const closed = [];
  for (let index = start; index < end; index++) {
    const bars = runtime.bars;
    closed.push({
      // The engine counts bar time in milliseconds; the SMC engine in seconds.
      time: bars.t[index]! / 1000,
      open: bars.o[index]!,
      high: bars.h[index]!,
      low: bars.l[index]!,
      close: bars.c[index]!,
      volume: bars.v[index]!,
    });
  }
  const engine = cached.runtime.update(closed, true);

  return {
    zones: engine.zones.map((zone) => ({ ...zone })),
    breaks: engine.breaks.map((event) => ({ ...event })),
    vwap: [...engine.vwap],
    times: engine.bars.map((bar) => bar.time),
    seconds,
  };
}
