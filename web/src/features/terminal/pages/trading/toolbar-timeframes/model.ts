import { TIMEFRAMES, QUICK_TIMEFRAMES, type Timeframe } from '../constants.ts';

export const DEFAULT_TOOLBAR_TIMEFRAMES = JSON.stringify(QUICK_TIMEFRAMES);

export function toolbarTimeframes(value?: string, active?: Timeframe): Timeframe[] {
  let selected: unknown;
  try {
    selected = JSON.parse(value ?? DEFAULT_TOOLBAR_TIMEFRAMES);
  } catch {
    selected = null;
  }
  const valid = Array.isArray(selected)
    ? TIMEFRAMES.filter((timeframe) => selected.includes(timeframe))
    : [];
  const configured: readonly Timeframe[] = valid.length ? valid : QUICK_TIMEFRAMES;

  return TIMEFRAMES.filter(
    (timeframe) => configured.includes(timeframe) || timeframe === active,
  );
}
