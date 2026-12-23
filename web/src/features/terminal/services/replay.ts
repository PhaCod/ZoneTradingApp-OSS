export const REPLAY_STEPS = [
  { value: 'chart', label: 'Chart TF' },
  { value: 'tick', label: 'Tick' },
  { value: '100ms', label: '100 ms', ms: 100 },
  { value: '250ms', label: '250 ms', ms: 250 },
  { value: '500ms', label: '500 ms', ms: 500 },
  { value: '1s', label: '1 second', ms: 1_000 },
  { value: '5s', label: '5 seconds', ms: 5_000 },
  { value: '15s', label: '15 seconds', ms: 15_000 },
  { value: '30s', label: '30 seconds', ms: 30_000 },
  { value: '1m', label: '1 minute', ms: 60_000 },
  { value: '5m', label: '5 minutes', ms: 300_000 },
  { value: '15m', label: '15 minutes', ms: 900_000 },
  { value: '30m', label: '30 minutes', ms: 1_800_000 },
  { value: '1h', label: '1 hour', ms: 3_600_000 },
] as const;

export type ReplayStep = (typeof REPLAY_STEPS)[number]['value'];
export type ReplayTick = {
  timeMs: number;
  sequence: number;
  bid: number;
  ask: number;
  last: number;
  volume: number;
  /** Built from an M1 bar where the broker kept no ticks (zero spread). */
  fromBar?: boolean;
};
export type ReplayTickPosition = { symbol: string; sequence: number };
export type ReplayTickEvent = ReplayTick & { symbol: string };
export type ReplayStartSelection = { symbol: string; timeframe: string; times: number[] };
export type ReplayTimeline = {
  start: number;
  end: number;
  stepMs: number;
  symbols: string[];
  selection?: ReplayStartSelection;
};

export const minuteStart = (timestamp: number) => Math.floor(timestamp / 60_000) * 60_000;

export function replayStepMs(step: ReplayStep, chartMs: number): number {
  const option = REPLAY_STEPS.find((option) => option.value === step);

  return option && 'ms' in option ? option.ms : chartMs;
}

export function compareTickPosition(
  a: ReplayTickPosition,
  b: ReplayTickPosition,
): number {
  return a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : a.sequence - b.sequence;
}

export function isReplayTickVisible(
  tick: ReplayTick,
  symbol: string,
  cursor: number,
  position: ReplayTickPosition | null,
): boolean {
  return (
    tick.timeMs < cursor ||
    (tick.timeMs === cursor &&
      (position == null ||
        compareTickPosition({ symbol, sequence: tick.sequence }, position) <= 0))
  );
}
