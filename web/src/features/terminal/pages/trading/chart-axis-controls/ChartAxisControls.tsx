import type { IChartApi } from 'lightweight-charts';
import { Bolt } from 'lucide-react';
import { useEffect, useState, type RefObject } from 'react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { updateChartPreferences } from '../../../hooks/useChartPreferences.ts';
import { ChartTimeZoneSelect } from '../chart-time-zone-select/ChartTimeZoneSelect.tsx';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';

export function ChartAxisControls({
  chartRef,
  containerRef,
  chartEpoch,
  timeZone,
  exchangeZone,
  backgroundColor,
  onSettings,
  referenceTime,
}: {
  chartRef: RefObject<IChartApi | null>;
  containerRef: RefObject<HTMLDivElement | null>;
  chartEpoch: number;
  timeZone: string;
  exchangeZone?: string;
  onSettings: () => void;
  backgroundColor: string;
  referenceTime?: number | null;
}) {
  const text = useTerminalText();
  const [size, setSize] = useState({ width: 74, height: 28 });
  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    let frame = 0;
    const measure = () => {
      const chart = chartRef.current;
      if (!chart) {
        return;
      }
      const next = {
        width: chart.priceScale('right').width?.() ?? 74,
        height: chart.timeScale().height?.() ?? 28,
      };
      setSize((old) =>
        old.width === next.width && old.height === next.height ? old : next,
      );
    };
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(container);
    frame = requestAnimationFrame(measure);

    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [chartEpoch, chartRef, containerRef]);

  return (
    <div
      className="absolute bottom-0 right-0 z-30 flex items-center text-muted-foreground"
      data-testid="chart-axis-controls"
      style={{
        height: size.height,
        backgroundColor,
      }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <span
        role="separator"
        aria-orientation="vertical"
        className="h-3.5 w-px shrink-0 bg-border"
      />
      <ChartTimeZoneSelect
        value={timeZone}
        exchangeZone={exchangeZone}
        referenceTime={referenceTime}
        compact
        onChange={(zone) => updateChartPreferences({ timeZone: zone })}
      />
      <div
        className="flex h-full shrink-0 items-center justify-center"
        style={{ width: size.width }}
      >
        <ControlButton
          type="button"
          title={text('Chart settings')}
          aria-label={text('Open chart settings')}
          onClick={onSettings}
          className="flex h-6 min-h-0 w-6 items-center justify-center rounded-sm bg-transparent p-0 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-primary/40"
        >
          <Bolt
            className="h-3.5 w-3.5"
            strokeWidth={1.5}
          />
        </ControlButton>
      </div>
    </div>
  );
}
