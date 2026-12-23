import { useQueries } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { toast } from '../../../terminal/services/toast.ts';
import { useAuthStore } from '../../../terminal/services/store/store.tsx';
import { createLatestSignalReader } from '../../notifications/latestSignal.ts';
import { numberInput } from '../../calculations/series.ts';
import { volumeHistoryOptions } from '../../history/volumeHistory.ts';
import {
  BubbleAlertTracker,
  claimBubbleAlert,
} from '../../notifications/BubbleAlertTracker.ts';
import { parseBubbleSettings } from '../bubble-chart/settings.ts';
import type { NativeStudyProps } from '../native-studies/types.ts';
import { WATCH_TIMEFRAMES } from '../volume-watch/model.ts';

const notificationFrames: readonly (readonly [string, number])[] = [
  ['1s', 1],
  ['5s', 5],
  ['15s', 15],
  ['30s', 30],
  ...WATCH_TIMEFRAMES,
];

export function BubbleNotifications(p: NativeStudyProps) {
  const { t, locale } = useI18n();
  const owner = useAuthStore((state) => state.user?.id ?? 'guest');
  const inputs = useMemo(() => parseBubbleSettings(p.bubbleSettings), [p.bubbleSettings]);
  const tracker = useMemo(
    () => new BubbleAlertTracker(`${owner}:${p.symbol}`),
    [p.symbol, owner],
  );
  const count = Math.round(numberInput(inputs, 'historyBars', 550, 120, 2000));
  const readLatest = useMemo(
    () => createLatestSignalReader(inputs, count),
    [inputs, count],
  );
  const cursor = p.clock ?? 0;
  const queries = useQueries({
    queries: notificationFrames.map(([, seconds]) =>
      volumeHistoryOptions(
        p.symbol,
        seconds,
        count,
        cursor,
        false,
        p.data.length > 0 && !p.replay,
      ),
    ),
  });
  useEffect(() => {
    const events = queries.flatMap((query, index) => {
      if (!query.data?.length || query.isError) {
        return [];
      }
      const [timeframe, seconds] = notificationFrames[index]!;
      const bars = query.data.filter((bar) => bar.time <= cursor);
      if (!bars.length) {
        return [];
      }
      const latest = readLatest(query.data, cursor);
      const event = tracker.observe(
        p.symbol,
        timeframe,
        seconds,
        latest,
        bars.at(-1)!.time,
      );

      return event && claimBubbleAlert(owner, event) ? [event] : [];
    });
    if (!events.length || p.replay) {
      return;
    }
    const format = new Intl.NumberFormat(locale, {
      notation: 'compact',
      maximumFractionDigits: 1,
    });
    const message = events
      .sort((a, b) => b.bubble.time - a.bubble.time)
      .map(
        (event) =>
          `${event.timeframe} ${t(event.bubble.direction === 1 ? 'studyBull' : 'studyBear')} ${format.format(event.bubble.volume)}`,
      )
      .join(' · ');
    toast.info(t('studyBubbleToastTitle'), `${p.symbol} · ${message}`, {
      durationMs: 8000,
    });
  }, [queries, tracker, readLatest, cursor, owner, p.symbol, p.replay, t, locale]);

  return null;
}
