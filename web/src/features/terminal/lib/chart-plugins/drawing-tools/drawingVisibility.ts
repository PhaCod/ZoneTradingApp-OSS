import type { DrawingLine } from '../../../pages/trading/constants.ts';
import {
  TF_INTERVAL_MS,
  TIMEFRAMES,
  type Timeframe,
} from '../../../pages/trading/constants.ts';

/** Quick visibility chooses a ceiling; the detailed checklist stays exact. */
export function timeframesAtOrBelow(timeframe: string): string[] {
  const duration = TF_INTERVAL_MS[timeframe as Timeframe];

  return TIMEFRAMES.filter((tf) => TF_INTERVAL_MS[tf] <= duration);
}

/** Read old per-tool restrictions without changing saved drawings on load. */
export function drawingTimeframes(drawing: DrawingLine): string[] | undefined {
  if (drawing.visibleTimeframes === null) {
    return undefined;
  }
  if (Array.isArray(drawing.visibleTimeframes)) {
    return [
      ...new Set(
        drawing.visibleTimeframes.filter((v) => typeof v === 'string' && v.length > 0),
      ),
    ];
  }
  const fib = drawing.type === 'fibonacci' || drawing.type === 'fibextension';
  const settings = fib
    ? drawing.fibSettings
    : drawing.type === 'position'
      ? drawing.positionSettings
      : undefined;
  let selected: string[] | undefined;
  if (settings?.restrictTimeframes ?? (fib && !!settings?.timeframes?.length)) {
    selected = Array.isArray(settings?.timeframes) ? [...settings.timeframes] : [];
  }
  if (drawing.visibility === 'tf') {
    return drawing.createdTf && (!selected || selected.includes(drawing.createdTf))
      ? [drawing.createdTf]
      : [];
  }

  return selected;
}

export function drawingVisibleOnTimeframe(
  drawing: DrawingLine,
  timeframe: string,
): boolean {
  const selected = drawingTimeframes(drawing);

  return selected === undefined || selected.includes(timeframe);
}

export function drawingVisibilityPatch(
  drawing: DrawingLine,
  timeframes: string[] | undefined,
): Partial<DrawingLine> {
  const selected = timeframes === undefined ? undefined : [...new Set(timeframes)];

  return {
    visibleTimeframes: selected ?? null,
    visibility: 'all',
    // Mirror existing per-tool settings so older saved configurations still
    // round-trip. The shared field remains authoritative for every tool.
    ...(drawing.fibSettings
      ? {
          fibSettings: {
            ...drawing.fibSettings,
            restrictTimeframes: selected !== undefined,
            timeframes: selected ?? [],
          },
        }
      : {}),
    ...(drawing.positionSettings
      ? {
          positionSettings: {
            ...drawing.positionSettings,
            restrictTimeframes: selected !== undefined,
            timeframes: selected ?? [],
          },
        }
      : {}),
  };
}
