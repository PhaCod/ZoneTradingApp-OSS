import { useEffect, useMemo, useRef } from 'react';
import type { Candle } from '../../../../shared/types/market.ts';
import type { IndicatorInstance } from '../../../indicators/registry/types.ts';
import { ScenePrimitive } from '../../../terminal/lib/overlay-indicators/scene.ts';
import { StudyRuntime } from '../../presentation/StudyRuntime.ts';
import { structureScene, trendScene } from '../../presentation/scenes.ts';
import type { NativeStudyProps } from '../native-studies/types.ts';

export function StudyOverlay({
  bars,
  instance,
  ...p
}: NativeStudyProps & { bars: Candle[]; instance: IndicatorInstance }) {
  const cursor = p.replay && p.cursor != null ? p.cursor / 1000 : (p.clock ?? 0);
  const runtime = useMemo(
    () =>
      new StudyRuntime(
        instance.definitionId === 'ict.market-structure' ? structureScene : trendScene,
      ),
    [instance.definitionId],
  );
  const scene = useMemo(
    () => runtime.calculate(bars, p.seconds, cursor, instance.inputs),
    [runtime, bars, p.seconds, cursor, instance.inputs],
  );
  const latest = useRef({ bars, scene });
  useEffect(() => {
    latest.current = { bars, scene };
  }, [bars, scene]);
  const primitive = useRef<ScenePrimitive | null>(null);
  useEffect(() => {
    const series = p.seriesRef.current;
    if (!series) {
      return;
    }
    const native = new ScenePrimitive(
      () => latest.current.bars,
      () => latest.current.scene,
      () => Math.max(0, series.data().length - latest.current.bars.length),
    );
    series.attachPrimitive(native);
    primitive.current = native;

    return () => {
      primitive.current = null;
      series.detachPrimitive(native);
    };
  }, [p.seriesRef, p.chartEpoch, p.symbol, p.seconds]);
  useEffect(() => primitive.current?.refresh(), [scene, p.chartEpoch]);

  return (
    <span
      className="sr-only"
      data-study={instance.definitionId}
      data-instance={instance.id}
      data-lines={scene.lines.length}
    >{`${instance.definitionId}: ${scene.lines.length} lines`}</span>
  );
}
