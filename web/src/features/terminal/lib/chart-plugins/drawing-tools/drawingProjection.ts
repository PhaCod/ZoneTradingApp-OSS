import type { DrawingLine } from '../../../pages/trading/constants.ts';
import { getFibSettings } from './fibonacci.ts';
import { getPositionSettings } from './positionSettings.ts';

export const supportsCurrentBarExtension = (d: DrawingLine) =>
  ['trendline', 'fibonacci', 'fibextension', 'rectangle', 'position'].includes(d.type);
export function drawingProjection(d: DrawingLine): { enabled: boolean; bars: number } {
  const fib =
    d.type === 'fibonacci' || d.type === 'fibextension' ? getFibSettings(d) : null;
  const value = fib?.extendBars ?? d.extendBars;

  return {
    enabled: fib?.extendFromCurrent ?? d.extendFromCurrent ?? false,
    bars: Number.isFinite(value) ? Math.max(0, Math.min(5000, Math.round(value!))) : 15,
  };
}
export function drawingProjectionPatch(
  d: DrawingLine,
  enabled: boolean,
  bars = drawingProjection(d).bars,
): Partial<DrawingLine> {
  const count = Number.isFinite(bars)
    ? Math.max(0, Math.min(5000, Math.round(bars)))
    : 15;
  if (d.type === 'fibonacci' || d.type === 'fibextension') {
    const s = getFibSettings(d);

    return {
      fibSettings: {
        ...s,
        extendFromCurrent: enabled,
        extendBars: count,
        extendRight: enabled ? false : s.extendRight,
      },
    };
  }

  return {
    extendFromCurrent: enabled,
    extendBars: count,
    ...(enabled ? { extendRight: false } : {}),
    ...(d.type === 'position' && enabled
      ? { positionSettings: { ...getPositionSettings(d), extendRight: false } }
      : {}),
  };
}
