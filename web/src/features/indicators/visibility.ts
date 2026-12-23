import { TIMEFRAMES, type Timeframe } from '../../shared/types/market.ts';
import type { JsonObject } from '../../shared/types/json.ts';
import type { IndicatorInstance } from './registry/types.ts';

/**
 * Shared indicator visibility model.
 *
 * `timeframes: []` means every timeframe (the historical ICT semantics) and
 * `['none']` means no timeframe. Any other list restricts the indicator to the
 * listed timeframes of the shared 24-value domain.
 */
export interface IndicatorVisibility {
  visible: boolean;
  timeframes: readonly string[];
}

export const NO_TIMEFRAMES = 'none';

export type TimeframeUnit = 'seconds' | 'minutes' | 'hours' | 'days';

export const TIMEFRAME_UNITS: readonly TimeframeUnit[] = [
  'seconds',
  'minutes',
  'hours',
  'days',
];

export function timeframeUnit(timeframe: Timeframe): TimeframeUnit {
  const suffix = timeframe.at(-1);

  return suffix === 's'
    ? 'seconds'
    : suffix === 'm'
      ? 'minutes'
      : suffix === 'h'
        ? 'hours'
        : 'days';
}

export const TIMEFRAME_GROUPS: readonly {
  unit: TimeframeUnit;
  timeframes: readonly Timeframe[];
}[] = TIMEFRAME_UNITS.map((unit) => ({
  unit,
  timeframes: TIMEFRAMES.filter((timeframe) => timeframeUnit(timeframe) === unit),
}));

/** Saved string list, deduplicated; non-string entries are ignored. */
export function normalizeTimeframes(value: unknown): string[] {
  return Array.isArray(value)
    ? [...new Set(value.filter((item): item is string => typeof item === 'string'))]
    : [];
}

export function showsAllTimeframes(timeframes: readonly string[]): boolean {
  return timeframes.length === 0;
}

/** Known timeframes the selection shows, in ascending duration order. */
export function selectedTimeframes(timeframes: readonly string[]): Timeframe[] {
  return showsAllTimeframes(timeframes)
    ? [...TIMEFRAMES]
    : TIMEFRAMES.filter((timeframe) => timeframes.includes(timeframe));
}

/** Converts an explicit selection to its saved form ([] = all, ['none'] = none). */
export function timeframeSelection(selected: Iterable<string>): string[] {
  const set = new Set(selected);
  const known = TIMEFRAMES.filter((timeframe) => set.has(timeframe));
  if (known.length === TIMEFRAMES.length) {
    return [];
  }

  return known.length ? known : [NO_TIMEFRAMES];
}

export function toggleTimeframe(
  timeframes: readonly string[],
  timeframe: Timeframe,
): string[] {
  const selected = new Set<string>(selectedTimeframes(timeframes));
  if (selected.has(timeframe)) {
    selected.delete(timeframe);
  } else {
    selected.add(timeframe);
  }

  return timeframeSelection(selected);
}

/** Selects or clears a whole unit group while keeping the other groups. */
export function setTimeframeGroup(
  timeframes: readonly string[],
  unit: TimeframeUnit,
  enabled: boolean,
): string[] {
  const selected = new Set<string>(selectedTimeframes(timeframes));
  for (const timeframe of TIMEFRAMES) {
    if (timeframeUnit(timeframe) === unit) {
      if (enabled) {
        selected.add(timeframe);
      } else {
        selected.delete(timeframe);
      }
    }
  }

  return timeframeSelection(selected);
}

export function timeframesFrom(
  timeframe: string,
  direction: 'only' | 'higher' | 'lower',
): string[] {
  const index = (TIMEFRAMES as readonly string[]).indexOf(timeframe);
  if (index < 0) {
    return [];
  }

  return timeframeSelection(
    direction === 'only'
      ? [timeframe]
      : direction === 'higher'
        ? TIMEFRAMES.slice(index)
        : TIMEFRAMES.slice(0, index + 1),
  );
}

export function visibleOnTimeframe(
  visibility: IndicatorVisibility,
  timeframe: string,
): boolean {
  return (
    visibility.visible &&
    (showsAllTimeframes(visibility.timeframes) ||
      visibility.timeframes.includes(timeframe))
  );
}

function visibilityExtension(instance: IndicatorInstance): JsonObject {
  const value = instance.extensions?.visibility;

  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

/**
 * Registry, native study and Pine instances: `enabled` is the global switch and the
 * timeframe list is additive under `extensions.visibility`, so Pine input IDs never collide.
 */
export function instanceVisibility(instance: IndicatorInstance): IndicatorVisibility {
  return {
    visible: instance.enabled,
    timeframes: normalizeTimeframes(visibilityExtension(instance).timeframes),
  };
}

export function withInstanceVisibility(
  instance: IndicatorInstance,
  visibility: IndicatorVisibility,
): IndicatorInstance {
  const extensions: JsonObject = { ...(instance.extensions ?? {}) };
  const rest = { ...visibilityExtension(instance) };
  delete rest.timeframes;
  if (showsAllTimeframes(visibility.timeframes)) {
    if (Object.keys(rest).length) {
      extensions.visibility = rest;
    } else {
      delete extensions.visibility;
    }
  } else {
    extensions.visibility = { ...rest, timeframes: [...visibility.timeframes] };
  }
  const next: IndicatorInstance = {
    ...instance,
    enabled: visibility.visible,
    extensions,
  };
  if (!Object.keys(extensions).length && !instance.extensions) {
    delete next.extensions;
  }

  return next;
}

export function instanceVisibleOnTimeframe(
  instance: IndicatorInstance,
  timeframe: string,
): boolean {
  return visibleOnTimeframe(instanceVisibility(instance), timeframe);
}

/**
 * Instances whose timeframe list includes the chart timeframe. `enabled` stays with each
 * renderer; ICT modules keep their own settings-based check. Returns the same array when
 * nothing is filtered so memoized renderers keep their identity.
 */
export function instancesForTimeframe<T extends IndicatorInstance>(
  instances: T[],
  timeframe: string,
): T[] {
  const shown = instances.filter((instance) => {
    const { timeframes } = instanceVisibility(instance);

    return showsAllTimeframes(timeframes) || timeframes.includes(timeframe);
  });

  return shown.length === instances.length ? instances : shown;
}
