import { BubbleChart } from '../bubble-chart/BubbleChart.tsx';
import { StudyOverlay } from '../study-overlay/StudyOverlay.tsx';
import { VolumeWatch } from '../volume-watch/VolumeWatch.tsx';
import type { NativeStudyProps } from './types.ts';
import { useStudyBars } from './useStudyBars.ts';
import { useStudyClock } from './useStudyClock.ts';
import { BubbleNotifications } from '../bubble-notifications/BubbleNotifications.tsx';
import { parseBubbleSettings } from '../bubble-chart/settings.ts';

const sceneDefinitions = new Set([
  'ict.market-structure',
  'zonetrading.trendline-architect',
]);

export function NativeStudies(p: NativeStudyProps) {
  const bars = useStudyBars(p);
  const clock = useStudyClock(!p.replay);
  const runtime = { ...p, clock };
  const notify =
    p.bubble && !p.replay && parseBubbleSettings(p.bubbleSettings).showToast === true;

  return (
    <>
      {notify && (
        <BubbleNotifications
          key={`${p.symbol}:${p.bubbleSettings}`}
          {...runtime}
        />
      )}
      {p.bubble && (
        <BubbleChart
          {...runtime}
          bars={bars}
        />
      )}
      {p.instances
        .filter((instance) => instance.enabled && instance.version === 1)
        .map((instance) =>
          instance.definitionId === 'zonetrading.volume-watch' ? (
            <VolumeWatch
              key={instance.id}
              {...runtime}
              instance={instance}
            />
          ) : sceneDefinitions.has(instance.definitionId) ? (
            <StudyOverlay
              key={instance.id}
              {...runtime}
              bars={bars}
              instance={instance}
            />
          ) : null,
        )}
    </>
  );
}
