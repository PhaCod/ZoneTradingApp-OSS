// Adapted from OpenCharts src/pages/trading/chartDataUpdates.ts (MIT).
type Bar = { time: unknown; open: number; high: number; low: number; close: number };
/** A replay tick normally changes only the tail. Full setData is reserved for
 * history repair, rewinds and scope changes so native pan/zoom stays intact. */
export function canUpdateChartTail(
  before: readonly Bar[],
  after: readonly Bar[],
): boolean {
  if (
    !before.length ||
    after.length < before.length ||
    after.length > before.length + 1
  ) {
    return false;
  }
  for (let i = 0; i < before.length - 1; i++) {
    const a = before[i]!;
    const b = after[i]!;
    if (
      a.time !== b.time ||
      a.open !== b.open ||
      a.high !== b.high ||
      a.low !== b.low ||
      a.close !== b.close
    ) {
      return false;
    }
  }

  return before.at(-1)!.time === after[before.length - 1]!.time;
}
