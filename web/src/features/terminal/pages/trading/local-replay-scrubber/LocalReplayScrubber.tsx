import { useMemo } from 'react';
import { ControlInput } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import type { Candle } from '../../../services/schemas.ts';
import { useTradingStore } from '../../../services/store/store.tsx';
import { TF_INTERVAL_MS, type Timeframe } from '../constants.ts';
import './local-replay-scrubber.css';

export function LocalReplayScrubber({
  candles,
  timeframe,
}: {
  candles: Candle[];
  timeframe: Timeframe;
}) {
  const text = useTerminalText();
  const cursor = useTradingStore((state) => state.replayCursorTimestamp);
  const step = useTradingStore((state) => state.replayStep);
  const ordered = useMemo(
    () => [...candles].sort((a, b) => Number(a.time) - Number(b.time)),
    [candles],
  );
  if (!cursor || ordered.length < 2) {
    return null;
  }
  const start = Number(ordered[0]!.time) * 1000;
  const end =
    Number(ordered[ordered.length - 1]!.time) * 1000 +
    (step === 'chart' ? 0 : (TF_INTERVAL_MS[timeframe] ?? 60_000) - 1);
  const value = Math.max(start, Math.min(end, cursor));
  const percent = ((value - start) / Math.max(1, end - start)) * 100;
  const seek = (next: number) =>
    useTradingStore.setState({
      replayCursorTimestamp: next,
      replayTickPosition: null,
      replayPaused: true,
    });

  return (
    <div className="local-replay-scrubber">
      <span className="local-replay-scrubber__date">
        {new Date(start).toLocaleDateString()}
      </span>
      <ControlInput
        type="range"
        min={start}
        max={end}
        value={value}
        onChange={(event) => seek(Number(event.target.value))}
        className="local-replay-scrubber__slider"
        aria-label={text('Replay position')}
      />
      <span className="local-replay-scrubber__percent">{percent.toFixed(0)}%</span>
      <span className="local-replay-scrubber__date">
        {new Date(end).toLocaleDateString()}
      </span>
    </div>
  );
}
