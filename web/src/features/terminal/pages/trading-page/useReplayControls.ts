import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import type { ReplayTimeline } from '../../services/replay.ts';
import type { ChartLayout } from '../trading/chartLayouts.ts';
import { api } from '../../services/api.ts';
import { useReplayTradingStore } from '../../services/replayTradingStore.ts';
import type { Candle } from '../../services/schemas.ts';
import { useTradingStore } from '../../services/store/store.tsx';
import { toast } from '../../services/toast.ts';
import { useShortcut } from '../../../keyboard-shortcuts/index.ts';
import { type Timeframe } from '../trading/constants.ts';
import { stepReplayCursor } from '../trading/replayCandles.ts';
import {
  loadReplayStartWindow,
  resolveRandomReplayStart,
  resolveReplayDate,
} from '../trading/replayStart.ts';

type ReplayTab = 'replay';

/** Replay start, stepping and multi-chart activation for the trading page. */
export function useReplayControls({
  candles,
  candlesArePlaceholder,
  chartLayout,
  fineTimeline,
  handleReplayHistoryLoaded,
  isReplaying,
  multiReplayTimeline,
  replaySourceCandles,
  selectedSymbol,
  setBottomTab,
  setMultiReplayTimeline,
  setReplayPickerActive,
  setShowBottomPanel,
  stepFineReplay,
  timeframe,
}: {
  candles: Candle[];
  candlesArePlaceholder: boolean;
  chartLayout: ChartLayout;
  fineTimeline: ReplayTimeline | null;
  handleReplayHistoryLoaded: (bars: Candle[]) => void;
  isReplaying: boolean;
  multiReplayTimeline: ReplayTimeline | null;
  replaySourceCandles: Candle[];
  selectedSymbol: string;
  setBottomTab: (tab: ReplayTab) => void;
  setMultiReplayTimeline: Dispatch<SetStateAction<ReplayTimeline | null>>;
  setReplayPickerActive: (active: boolean) => void;
  setShowBottomPanel: (show: boolean) => void;
  stepFineReplay: (direction: -1 | 1) => void;
  timeframe: Timeframe;
}) {
  const startRequest = useRef(0);
  const replaySelectionRef = useRef(fineTimeline?.selection);
  replaySelectionRef.current = fineTimeline?.selection;
  useEffect(() => {
    startRequest.current++;
  }, [chartLayout, selectedSymbol, timeframe]);
  const selectReplayStart = useCallback(
    async (timestamp: number, initialCandles?: Candle[]) => {
      const selection = fineTimeline?.selection;
      if (!selection) {
        throw new Error('Select a chart for replay first.');
      }
      const request = ++startRequest.current;
      const version = useTradingStore.getState().replayVersion;
      let resolved = timestamp;
      let loaded: Candle[] = initialCandles ?? [];
      if (!loaded.length && !selection.times.includes(timestamp)) {
        const result = await resolveReplayDate({
          timestamp,
          timeframe: selection.timeframe,
          fetchRange: (range) =>
            loadReplayStartWindow(selection.timeframe as Timeframe, range, (tf, window) =>
              api.getCandles(selection.symbol, tf, 2_000, window),
            ),
        });
        resolved = result.timestamp;
        loaded = result.candles;
      }
      if (
        request !== startRequest.current ||
        version !== useTradingStore.getState().replayVersion ||
        replaySelectionRef.current?.symbol !== selection.symbol ||
        replaySelectionRef.current?.timeframe !== selection.timeframe
      ) {
        return;
      }
      if (chartLayout === '1' && loaded.length) {
        handleReplayHistoryLoaded(loaded);
      }
      if (chartLayout !== '1') {
        setMultiReplayTimeline((current) =>
          current ? { ...current, start: Math.min(current.start, resolved) } : current,
        );
      }
      if (!useTradingStore.getState().isReplaying) {
        useTradingStore
          .getState()
          .onReplayStateChanged('started', { cursorTimestamp: resolved });
      }
      useTradingStore.setState({
        replayCursorTimestamp: resolved,
        replayTickPosition: null,
        replayPaused: true,
        replayError: null,
      });
      setReplayPickerActive(false);
      setBottomTab('replay');
    },
    [
      chartLayout,
      fineTimeline,
      handleReplayHistoryLoaded,
      setBottomTab,
      setMultiReplayTimeline,
      setReplayPickerActive,
    ],
  );
  const selectRandomReplayStart = useCallback(
    async (years: number) => {
      const selection = fineTimeline?.selection;
      if (!selection || !fineTimeline) {
        throw new Error('Select a chart for replay first.');
      }
      const request = ++startRequest.current;
      const version = useTradingStore.getState().replayVersion;
      const result = await resolveRandomReplayStart({
        timeframe: selection.timeframe,
        loadedStart: fineTimeline.start,
        years,
        fetchRange: (range) =>
          loadReplayStartWindow(selection.timeframe as Timeframe, range, (tf, window) =>
            api.getCandles(selection.symbol, tf, 2_000, window),
          ),
      });
      if (
        request !== startRequest.current ||
        version !== useTradingStore.getState().replayVersion ||
        replaySelectionRef.current?.symbol !== selection.symbol ||
        replaySelectionRef.current?.timeframe !== selection.timeframe
      ) {
        return;
      }
      await selectReplayStart(result.timestamp, result.candles);
    },
    [fineTimeline, selectReplayStart],
  );
  const [multiReplayActivation, setMultiReplayActivation] = useState(0);
  const toggleReplay = useCallback(() => {
    if (isReplaying) {
      useTradingStore.setState({ replayPaused: true });
      if (useReplayTradingStore.getState().loading) {
        toast.info(
          'Replay',
          'Finishing historical order execution. Exit when loading completes.',
        );

        return;
      }
      useTradingStore.getState().onReplayStateChanged('stopped');
      setReplayPickerActive(false);

      return;
    }
    if (chartLayout !== '1') {
      setMultiReplayActivation((value) => value + 1);
      setReplayPickerActive(true);
      setBottomTab('replay');
      setShowBottomPanel(true);

      return;
    }
    const ordered = [...candles].sort((a, b) => Number(a.time) - Number(b.time));
    if (ordered.length < 2 || candlesArePlaceholder) {
      return;
    }
    const start =
      Number(ordered[ordered.length - 1]?.time ?? ordered[0]?.time ?? 0) * 1000;
    useTradingStore.setState({ replayCursorTimestamp: start });
    useTradingStore
      .getState()
      .onReplayStateChanged('started', { cursorTimestamp: start });
    useTradingStore.setState({ replayPaused: true });
    setReplayPickerActive(true);
    setBottomTab('replay');
    setShowBottomPanel(true);
  }, [
    candles,
    candlesArePlaceholder,
    isReplaying,
    chartLayout,
    setShowBottomPanel,
    setBottomTab,
    setReplayPickerActive,
  ]);
  const chooseReplayBar = useCallback(
    (timestamp: number) => {
      useTradingStore.setState({
        replayCursorTimestamp: timestamp,
        replayTickPosition: null,
        replayPaused: true,
      });
      setReplayPickerActive(false);
    },
    [setReplayPickerActive],
  );
  const stepReplay = useCallback(
    (direction: -1 | 1) => {
      if (useTradingStore.getState().replayStep !== 'chart') {
        stepFineReplay(direction);

        return;
      }
      const ordered = replaySourceCandles;
      if (ordered.length === 0) {
        return;
      }
      const cursor =
        useTradingStore.getState().replayCursorTimestamp ??
        Number(ordered[0]!.time) * 1000;
      const nextCandle =
        direction === 1
          ? (ordered.find((candle) => candle.time * 1_000 > cursor) ??
            ordered[ordered.length - 1]!)
          : ordered.reduce(
              (previous, candle) => (candle.time * 1_000 < cursor ? candle : previous),
              ordered[0]!,
            );
      useTradingStore.setState({
        replayCursorTimestamp: nextCandle.time * 1_000,
        replayTickPosition: null,
        replayPaused: true,
      });
    },
    [replaySourceCandles, stepFineReplay],
  );
  const handleMultiReplayActivated = useCallback(() => {
    setBottomTab('replay');
    setShowBottomPanel(true);
  }, [setShowBottomPanel, setBottomTab]);
  const startMultiReplay = useCallback(() => {
    if (!multiReplayTimeline) {
      return;
    }
    useTradingStore.getState().onReplayStateChanged('started', {
      cursorTimestamp: multiReplayTimeline.end,
    });
    useTradingStore.setState({ replayPaused: true });
    setReplayPickerActive(true);
    handleMultiReplayActivated();
  }, [handleMultiReplayActivated, multiReplayTimeline, setReplayPickerActive]);
  const stepMultiReplay = useCallback(
    (direction: -1 | 1) => {
      if (useTradingStore.getState().replayStep !== 'chart') {
        stepFineReplay(direction);

        return;
      }
      if (!multiReplayTimeline) {
        return;
      }
      const cursor =
        useTradingStore.getState().replayCursorTimestamp ?? multiReplayTimeline.start;
      useTradingStore.setState({
        replayCursorTimestamp: stepReplayCursor(
          cursor,
          direction,
          multiReplayTimeline.stepMs,
          multiReplayTimeline.start,
          multiReplayTimeline.end,
        ),
        replayPaused: true,
        replayTickPosition: null,
      });
    },
    [multiReplayTimeline, stepFineReplay],
  );
  const handleMultiReplayPicked = useCallback(
    () => setReplayPickerActive(false),
    [setReplayPickerActive],
  );
  // Rebindable replay steps; deferred so a selected drawing's arrow nudge wins.
  useShortcut(
    'replay.stepBack',
    () => (chartLayout === '1' ? stepReplay : stepMultiReplay)(-1),
    { enabled: isReplaying, deferred: true },
  );
  useShortcut(
    'replay.stepForward',
    () => (chartLayout === '1' ? stepReplay : stepMultiReplay)(1),
    { enabled: isReplaying, deferred: true },
  );

  return {
    selectReplayStart,
    selectRandomReplayStart,
    multiReplayActivation,
    toggleReplay,
    chooseReplayBar,
    stepReplay,
    handleMultiReplayActivated,
    startMultiReplay,
    stepMultiReplay,
    handleMultiReplayPicked,
  };
}
