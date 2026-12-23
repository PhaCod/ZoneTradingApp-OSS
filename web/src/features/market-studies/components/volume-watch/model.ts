import type { Candle } from '../../../../shared/types/market.ts';
import type { JsonObject } from '../../../../shared/types/json.ts';
import { calculateBubbles } from '../../calculations/bubbles.ts';
import { closedBars } from '../../calculations/series.ts';
import { calculateStructure } from '../../calculations/structure.ts';

export const WATCH_TIMEFRAMES = [
  ['S1', 1],
  ['S5', 5],
  ['S15', 15],
  ['S30', 30],
  ['M1', 60],
  ['M2', 120],
  ['M3', 180],
  ['M4', 240],
  ['M5', 300],
  ['M6', 360],
  ['M10', 600],
  ['M12', 720],
  ['M15', 900],
  ['M20', 1200],
  ['M30', 1800],
  ['H1', 3600],
  ['H2', 7200],
  ['H3', 10800],
  ['H4', 14400],
  ['H6', 21600],
  ['H8', 28800],
  ['H12', 43200],
  ['D1', 86400],
  ['W1', 604800],
] as const;

export function watchTimeframes(value: unknown) {
  const names =
    typeof value === 'string'
      ? [
          ...new Set(
            value
              .toUpperCase()
              .split(/[,;\s]+/)
              .filter(Boolean),
          ),
        ]
      : ['M1', 'M2', 'M3', 'M5', 'M6', 'M10', 'M15', 'M30', 'H1', 'H4', 'D1'];
  const selected = names
    .flatMap((name) => {
      const entry = WATCH_TIMEFRAMES.find(([label]) => label === name);

      return entry ? [entry] : [];
    })
    .slice(0, WATCH_TIMEFRAMES.length);

  return { selected, invalid: selected.length !== names.length || !selected.length };
}

export function volumeWatchRow(
  history: readonly Candle[],
  seconds: number,
  cursor: number,
  inputs: JsonObject,
) {
  // Provisional bubble is explicitly labeled live. Structure is always confirmed.
  const visible = history.filter((bar) => bar.time <= cursor);
  const confirmed = closedBars(visible, seconds, cursor);
  const bars = inputs.confirmedOnly ? confirmed : visible;
  const bubble = calculateBubbles(bars, inputs).at(-1) ?? null;
  const structure =
    calculateStructure(confirmed, { pivotLength: inputs.pivotLength ?? 3 }).at(-1) ??
    null;
  const age = bubble ? Math.max(0, visible.length - 1 - bubble.index) : null;
  const closed = bubble ? bubble.time + seconds <= cursor : false;

  return { bubble, structure, age, closed };
}
