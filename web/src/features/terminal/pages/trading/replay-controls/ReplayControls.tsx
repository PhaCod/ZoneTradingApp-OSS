import {
  ChevronLeft,
  ChevronRight,
  Loader2,
  MousePointer2,
  Pause,
  Play,
  RotateCcw,
  Shuffle,
  Square,
} from 'lucide-react';
import { useMemo, useState, type ComponentPropsWithoutRef } from 'react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { Tooltip } from '../../../../../shared/ui/index.ts';
import { cn } from '../../../lib/utils.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import {
  REPLAY_STEPS,
  type ReplayStartSelection,
  type ReplayStep,
} from '../../../services/replay.ts';
import { useReplayTradingStore } from '../../../services/replayTradingStore.ts';
import type { Candle } from '../../../services/schemas.ts';
import { useTradingStore } from '../../../services/store/store.tsx';
import { TF_INTERVAL_MS, type Timeframe } from '../constants.ts';
import { ReplayDatePicker } from '../replay-date-picker/ReplayDatePicker.tsx';
import { ReplayDropdown } from '../replay-dropdown/ReplayDropdown.tsx';
import { randomReplayStart } from '../replayStart.ts';
import './replay-controls.css';

const SPEEDS = [0.5, 1, 2, 5, 10] as const;
const STEP_OPTIONS = REPLAY_STEPS.map((option) => ({
  ...option,
  group:
    option.value === 'chart'
      ? 'Chart timeframe'
      : option.value === 'tick' || option.value.endsWith('s')
        ? 'Ticks & seconds'
        : 'Minutes & hours',
}));
const SPEED_OPTIONS = SPEEDS.map((speed) => ({
  value: String(speed),
  label: speed + 'x',
}));
const RANDOM_OPTIONS = [1, 3, 5, 10].map((years) => ({
  value: String(years),
  label: years + (years === 1 ? ' year' : ' years'),
  caption: years + 'y',
}));
const CLOCK = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

function ReplayButton({
  title,
  className,
  ...props
}: ComponentPropsWithoutRef<typeof ControlButton> & { title: string }) {
  return (
    <Tooltip
      content={title}
      placement="top"
      delay={180}
      closeDelay={0}
      offset={6}
      wrapTrigger
      triggerClassName="replay-controls__tooltip-trigger"
    >
      <ControlButton
        {...props}
        aria-label={props['aria-label'] ?? title}
        className={cn('replay-controls__button', className)}
      />
    </Tooltip>
  );
}

export function ReplayControls({
  candles,
  timeframe,
  pickerActive,
  onTogglePicker,
  onExit,
  onStep,
  timeline,
  onStart,
  onSelectStart,
  onRandomStart,
}: {
  candles: Candle[];
  timeframe: Timeframe;
  pickerActive: boolean;
  onTogglePicker: () => void;
  onExit: () => void;
  onStep: (direction: -1 | 1) => void;
  timeline?: {
    start: number;
    end: number;
    stepMs?: number;
    selection?: ReplayStartSelection;
  };
  onStart?: () => void;
  onSelectStart?: (timestamp: number) => Promise<void> | void;
  onRandomStart?: (years: number) => Promise<void> | void;
}) {
  const text = useTerminalText();
  const isReplaying = useTradingStore((state) => state.isReplaying);
  const paused = useTradingStore((state) => state.replayPaused);
  const speed = useTradingStore((state) => state.replaySpeed);
  const cursor = useTradingStore((state) => state.replayCursorTimestamp);
  const step = useTradingStore((state) => state.replayStep);
  const loading = useTradingStore((state) => state.replayLoading);
  const executing = useReplayTradingStore((state) => state.loading);
  const error = useTradingStore((state) => state.replayError);
  const tickPosition = useTradingStore((state) => state.replayTickPosition);
  const [startError, setStartError] = useState<string | null>(null);
  const [selectingStart, setSelectingStart] = useState(false);
  const [randomYears, setRandomYears] = useState(3);
  const ordered = useMemo(() => [...candles].sort((a, b) => a.time - b.time), [candles]);
  const start = timeline?.start ?? Number(ordered[0]?.time ?? 0) * 1_000;
  const chartStepMs = timeline?.stepMs ?? TF_INTERVAL_MS[timeframe] ?? 60_000;
  const end =
    (timeline?.end ?? Number(ordered[ordered.length - 1]?.time ?? 0) * 1_000) +
    (step === 'chart' ? 0 : chartStepMs - 1);
  const current = Math.max(start, Math.min(end, cursor ?? end));
  const availableTimes = useMemo(
    () =>
      timeline
        ? (timeline.selection?.times ?? [])
        : ordered.map((bar) => bar.time * 1_000),
    [timeline, ordered],
  );
  const busy = loading || selectingStart;
  const valid = end > start && (timeline != null || ordered.length > 1);
  const canStart = onSelectStart != null || isReplaying;
  const setCursor = (timestamp: number) =>
    useTradingStore.setState({
      replayCursorTimestamp: Math.max(start, Math.min(end, timestamp)),
      replayPaused: true,
      replayTickPosition: null,
      replayError: null,
    });
  const performStart = async (action: () => Promise<void> | void) => {
    if (selectingStart) {
      return;
    }
    setStartError(null);
    setSelectingStart(true);
    try {
      await action();
    } catch (error) {
      setStartError(
        error instanceof Error
          ? text(error.message)
          : text('Unable to load this starting candle.'),
      );
    } finally {
      setSelectingStart(false);
    }
  };
  const selectStart = (timestamp: number) => {
    if (!Number.isFinite(timestamp) || timestamp > Date.now()) {
      setStartError(text('Choose a valid date in the past.'));

      return;
    }

    return performStart(() =>
      onSelectStart ? onSelectStart(timestamp) : setCursor(timestamp),
    );
  };
  const arrowStep = (direction: -1 | 1) => {
    if (isReplaying && !busy) {
      onStep(direction);
    }
  };

  if (!valid) {
    return (
      <div className="replay-controls__empty">{text('Select a chart for replay.')}</div>
    );
  }

  return (
    <div className="terminal-replay-controls">
      <div
        role="toolbar"
        aria-label={text('Replay controls')}
        className="replay-toolbar replay-controls__scroll"
      >
        <div className="replay-controls__layout">
          <div className="replay-controls__left">
            <div className="replay-controls__clock">
              <time
                dateTime={new Date(current).toISOString()}
                className="replay-controls__time"
              >
                {CLOCK.format(current)}
                <span className="replay-controls__label">
                  .{String(Math.floor(current % 1_000)).padStart(3, '0')}
                </span>
              </time>
              <span
                role="status"
                className="replay-controls__status"
                data-playing={isReplaying && !paused && !selectingStart}
                data-selecting={selectingStart}
              >
                {selectingStart && (
                  <Loader2 className="replay-controls__spinner animate-spin" />
                )}
                {selectingStart
                  ? text('Selecting')
                  : !isReplaying
                    ? text('Replay')
                    : paused
                      ? text('Paused')
                      : text('Playing')}
              </span>
              {step === 'tick' && tickPosition && (
                <span className="replay-controls__tick">
                  {tickPosition.symbol} #{tickPosition.sequence + 1}
                </span>
              )}
            </div>
            <div
              role="group"
              aria-label={text('Replay pace')}
              className="replay-controls__pace replay-controls__section"
            >
              <div className="replay-controls__field">
                <span className="replay-controls__label">{text('Step')}</span>
                <ReplayDropdown
                  label={text('Replay step')}
                  value={step}
                  options={STEP_OPTIONS}
                  onArrowStep={arrowStep}
                  onChange={(value) =>
                    useTradingStore.setState({
                      replayStep: value as ReplayStep,
                      replayTickPosition: null,
                      replayPaused: true,
                      replayError: null,
                    })
                  }
                  className="replay-controls__step-select"
                  showChevron={false}
                />
              </div>
              <div className="replay-controls__field">
                <span className="replay-controls__label">{text('Speed')}</span>
                <ReplayDropdown
                  label={text('Replay speed')}
                  value={String(speed)}
                  options={SPEED_OPTIONS}
                  onArrowStep={arrowStep}
                  onChange={(value) =>
                    useTradingStore
                      .getState()
                      .onReplayStateChanged('speed', { speed: Number(value) })
                  }
                  className="replay-controls__speed-select"
                  showChevron={false}
                />
              </div>
            </div>
          </div>
          <div
            role="group"
            aria-label={text('Replay playback')}
            className="replay-controls__playback"
          >
            <ReplayButton
              type="button"
              disabled={busy || !isReplaying}
              onClick={() => onStep(-1)}
              title={`${text('Previous step')} (ArrowLeft)`}
              aria-label={text('Previous step')}
              className="replay-controls__button--icon"
            >
              <ChevronLeft
                className="replay-controls__icon"
                strokeWidth={1.7}
                aria-hidden="true"
              />
            </ReplayButton>
            <ReplayButton
              type="button"
              disabled={selectingStart || (!isReplaying && !onStart && !onSelectStart)}
              onClick={() => {
                if (isReplaying) {
                  useTradingStore
                    .getState()
                    .onReplayStateChanged(paused ? 'resumed' : 'paused');
                } else if (onSelectStart) {
                  void selectStart(end);
                } else {
                  onStart?.();
                }
              }}
              title={text(isReplaying && !paused ? 'Pause' : 'Play')}
              aria-label={text(isReplaying && !paused ? 'Pause replay' : 'Play replay')}
              className="replay-controls__button--icon replay-controls__button--play"
            >
              {isReplaying && !paused ? (
                <Pause
                  className="replay-controls__icon"
                  strokeWidth={1.7}
                  aria-hidden="true"
                />
              ) : (
                <Play
                  className="replay-controls__icon"
                  strokeWidth={1.7}
                  aria-hidden="true"
                />
              )}
            </ReplayButton>
            <ReplayButton
              type="button"
              disabled={busy || !isReplaying}
              onClick={() => onStep(1)}
              title={`${text('Next step')} (ArrowRight)`}
              aria-label={text('Next step')}
              className="replay-controls__button--icon"
            >
              <ChevronRight
                className="replay-controls__icon"
                strokeWidth={1.7}
                aria-hidden="true"
              />
            </ReplayButton>
            <span
              role="separator"
              aria-orientation="vertical"
              className="replay-controls__separator"
            />
            <ReplayButton
              type="button"
              disabled={executing}
              onClick={onExit}
              title={text('Exit replay')}
              aria-label={text('Exit replay')}
              className="replay-controls__button--icon replay-controls__button--exit"
            >
              <Square
                className="replay-controls__icon"
                strokeWidth={1.7}
                aria-hidden="true"
              />
            </ReplayButton>
          </div>
          <div className="replay-controls__right">
            <div
              role="group"
              aria-label={text('Random start')}
              className="replay-controls__random"
            >
              <ReplayButton
                type="button"
                disabled={
                  busy || (!onRandomStart && (!canStart || availableTimes.length < 2))
                }
                onClick={(event) => {
                  event.currentTarget.blur();
                  if (onRandomStart) {
                    void performStart(() => onRandomStart(randomYears));

                    return;
                  }
                  const timestamp = randomReplayStart(availableTimes);
                  if (timestamp != null) {
                    void selectStart(timestamp);
                  }
                }}
                title={
                  onRandomStart
                    ? text('Random candle from broker history')
                    : text('Random starting candle from available history')
                }
                aria-label={text('Random starting candle')}
                className="replay-controls__button--random"
              >
                <Shuffle
                  className="replay-controls__icon"
                  strokeWidth={1.7}
                  aria-hidden="true"
                />
                {text('Random')}
              </ReplayButton>
              {onRandomStart && (
                <ReplayDropdown
                  label={text('Random history range')}
                  value={String(randomYears)}
                  options={RANDOM_OPTIONS}
                  disabled={busy}
                  onArrowStep={arrowStep}
                  onChange={(value) => setRandomYears(Number(value))}
                  className="replay-controls__range-select"
                  showChevron={false}
                />
              )}
            </div>
            <div
              role="group"
              aria-label={text('Replay start date')}
              className="replay-controls__date replay-controls__section"
            >
              <span className="replay-controls__label">{text('Start')}</span>
              <ReplayDatePicker
                value={current}
                disabled={busy || !canStart}
                onSelect={(timestamp) => {
                  void selectStart(timestamp);
                }}
              />
            </div>
            <div
              role="group"
              aria-label={text('Replay tools')}
              className="replay-controls__tools replay-controls__section"
            >
              <ReplayButton
                type="button"
                disabled={selectingStart}
                onClick={onTogglePicker}
                aria-label={text('Choose bar')}
                aria-pressed={pickerActive}
                title={text('Choose bar')}
                className="replay-controls__button--icon"
              >
                <MousePointer2
                  className="replay-controls__icon"
                  strokeWidth={1.7}
                  aria-hidden="true"
                />
              </ReplayButton>
              <ReplayButton
                type="button"
                disabled={!isReplaying || selectingStart}
                onClick={() => setCursor(start)}
                title={text('Reset cursor')}
                aria-label={text('Reset replay')}
                className="replay-controls__button--icon"
              >
                <RotateCcw
                  className="replay-controls__icon"
                  strokeWidth={1.7}
                  aria-hidden="true"
                />
              </ReplayButton>
            </div>
          </div>
        </div>
      </div>
      {(startError || error) && (
        <p
          role="alert"
          className="replay-controls__error text-destructive"
        >
          {text(startError || error || '')}
        </p>
      )}
    </div>
  );
}
