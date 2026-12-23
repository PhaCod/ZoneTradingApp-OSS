import { useEffect, useMemo, useRef } from 'react';
import type { Candle } from '../../../../shared/types/market.ts';
import { calculateBubbles } from '../../calculations/bubbles.ts';
import { closedBars, numberInput } from '../../calculations/series.ts';
import type { NativeStudyProps } from '../native-studies/types.ts';
import { BubblePrimitive } from './BubblePrimitive.ts';
import { parseBubbleSettings } from './settings.ts';
import {
  footprintBackground,
  footprintBubbleColor,
} from '../../../terminal/lib/footprint/colors.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';

export function BubbleChart({ bars, ...p }: NativeStudyProps & { bars: Candle[] }) {
  const { t } = useI18n();
  const primitive = useRef<BubblePrimitive | null>(null);
  const inputs = useMemo(() => parseBubbleSettings(p.bubbleSettings), [p.bubbleSettings]);
  const history = useMemo(
    () => bars.slice(-Math.round(numberInput(inputs, 'historyBars', 550, 120, 2000))),
    [bars, inputs],
  );
  const cursor = p.replay && p.cursor != null ? p.cursor / 1000 : (p.clock ?? 0);
  const marks = useMemo(
    () =>
      calculateBubbles(
        inputs.confirmedOnly
          ? closedBars(history, p.seconds, cursor)
          : history.filter((bar) => bar.time <= cursor),
        inputs,
      ),
    [history, inputs, p.seconds, cursor],
  );
  useEffect(() => {
    const series = p.seriesRef.current;
    if (!series) {
      return;
    }
    const native = new BubblePrimitive();
    series.attachPrimitive(native);
    primitive.current = native;

    return () => {
      primitive.current = null;
      series.detachPrimitive(native);
    };
  }, [p.seriesRef, p.chartEpoch, p.symbol, p.seconds]);
  useEffect(() => {
    const opacity = numberInput(inputs, 'opacity', 70, 5, 100) / 100;
    const background = footprintBackground(p.background, p.dark);
    primitive.current?.setData(
      marks.slice(-Math.round(numberInput(inputs, 'maxBubbles', 70, 1, 1000))),
      {
        sensitivity: numberInput(inputs, 'sensitivity', 1, 0.1, 5),
        scale: numberInput(inputs, 'pixelScale', 1, 0.25, 4),
        opacity,
        showVolume: inputs.showVolume === true,
        up: footprintBubbleColor(p.upColor, true, background, opacity),
        down: footprintBubbleColor(p.downColor, false, background, opacity),
      },
      Math.max(0, (p.seriesRef.current?.data().length ?? 0) - history.length),
    );
  }, [
    marks,
    inputs,
    history.length,
    p.upColor,
    p.downColor,
    p.background,
    p.dark,
    p.chartEpoch,
    p.seriesRef,
  ]);

  return (
    <span
      className="sr-only"
      data-testid="bubble-chart-status"
      role="img"
      aria-label={`${marks.length} ${t(marks.length === 1 ? 'studyLiquidityBubble' : 'studyLiquidityBubbles')}`}
    >
      {bars.length
        ? `${marks.length} ${t(marks.length === 1 ? 'studyBubbleSingular' : 'studyBubbles')}`
        : t('studyLoadingBubbles')}
    </span>
  );
}
