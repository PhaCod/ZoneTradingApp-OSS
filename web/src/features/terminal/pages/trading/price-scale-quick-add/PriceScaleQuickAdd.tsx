import type { IChartApi, ISeriesApi, MouseEventParams, Time } from 'lightweight-charts';
import { Plus } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import './price-scale-quick-add.css';

const HIDE_DELAY_MS = 250;

interface Anchor {
  /** Crosshair y inside the price pane. */
  paneY: number;
  top: number;
  right: number;
}

/**
 * TradingView-style "+" at the price scale's edge, following the crosshair. It
 * subscribes to the crosshair itself so hovering never re-renders the chart, and
 * stays while the pointer moves from the pane onto it.
 */
export function PriceScaleQuickAdd({
  chartRef,
  seriesRef,
  containerRef,
  chartEpoch,
  onOpen,
}: {
  chartRef: RefObject<IChartApi | null>;
  seriesRef: RefObject<ISeriesApi<'Candlestick'> | null>;
  containerRef: RefObject<HTMLDivElement | null>;
  chartEpoch: number;
  onOpen: (price: number, x: number, y: number) => void;
}) {
  const text = useTerminalText();
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const hovered = useRef(false);
  const hideTimer = useRef(0);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const lastTime = useRef<Time | null>(null);
  const anchorRef = useRef<Anchor | null>(null);
  anchorRef.current = anchor;

  // Leaving the canvas for the button clears the chart's crosshair (its mouseleave
  // arrives after our pointerenter); pin it at the hovered price so the
  // price-scale label stays visible beside the "+".
  const pinCrosshair = useCallback(() => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    // Right of the last bar the pointer has no time: keep the line on the latest bar.
    const time = lastTime.current ?? series?.data().at(-1)?.time ?? null;
    const current = anchorRef.current;
    const price = current ? series?.coordinateToPrice(current.paneY) : null;
    if (chart && series && time !== null && price != null) {
      // After the chart has finished handling its own mouseleave.
      requestAnimationFrame(() => {
        if (hovered.current) {
          chart.setCrosshairPosition(price, time, series);
        }
      });
    }
  }, [chartRef, seriesRef]);
  const visible = anchor !== null;

  // The button sits over the chart: pass wheel zoom/scroll through to the chart
  // element beneath it so hovering "+" never blocks zooming.
  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!visible || !wrapper) {
      return;
    }
    const forward = (event: WheelEvent) => {
      const container = containerRef.current;
      const target = document
        .elementsFromPoint(event.clientX, event.clientY)
        .find((element) => !wrapper.contains(element) && container?.contains(element));
      if (!target) {
        return;
      }
      event.preventDefault();
      target.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          clientX: event.clientX,
          clientY: event.clientY,
          screenX: event.screenX,
          screenY: event.screenY,
          deltaX: event.deltaX,
          deltaY: event.deltaY,
          deltaZ: event.deltaZ,
          deltaMode: event.deltaMode,
          ctrlKey: event.ctrlKey,
          shiftKey: event.shiftKey,
          altKey: event.altKey,
          metaKey: event.metaKey,
        }),
      );
    };
    wrapper.addEventListener('wheel', forward, { passive: false });

    return () => wrapper.removeEventListener('wheel', forward);
  }, [visible, containerRef]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) {
      return;
    }
    const hideSoon = () => {
      window.clearTimeout(hideTimer.current);
      hideTimer.current = window.setTimeout(() => {
        if (!hovered.current) {
          setAnchor(null);
        }
      }, HIDE_DELAY_MS);
    };
    const onMove = (param: MouseEventParams<Time>) => {
      const container = containerRef.current;
      const parent = container?.parentElement;
      const point = param.point;
      const paneHeight = container
        ? container.clientHeight - (chart.timeScale().height?.() ?? 0)
        : 0;
      if (!point && hovered.current) {
        pinCrosshair();

        return;
      }
      if (!container || !parent || !point || point.y < 0 || point.y > paneHeight) {
        hideSoon();

        return;
      }
      window.clearTimeout(hideTimer.current);
      lastTime.current =
        param.time ?? chart.timeScale().coordinateToTime(point.x) ?? null;
      const box = container.getBoundingClientRect();
      const outer = parent.getBoundingClientRect();
      const scale = chart.priceScale('right').width?.() ?? 0;
      const next = {
        paneY: point.y,
        top: box.top - outer.top + point.y,
        right: outer.right - box.right + scale,
      };
      setAnchor((old) =>
        old && old.paneY === next.paneY && old.right === next.right ? old : next,
      );
    };
    chart.subscribeCrosshairMove(onMove);

    return () => {
      chart.unsubscribeCrosshairMove(onMove);
      window.clearTimeout(hideTimer.current);
    };
  }, [chartEpoch, chartRef, containerRef, pinCrosshair]);

  if (!anchor) {
    return null;
  }

  return (
    <div
      ref={wrapperRef}
      className="price-scale-quick-add"
      style={{ top: anchor.top, right: anchor.right }}
      onPointerEnter={() => {
        hovered.current = true;
        window.clearTimeout(hideTimer.current);
        pinCrosshair();
      }}
      onPointerLeave={(event) => {
        hovered.current = false;
        const target = event.relatedTarget;
        if (!(target instanceof Node && containerRef.current?.contains(target))) {
          chartRef.current?.clearCrosshairPosition();
        }
        hideTimer.current = window.setTimeout(() => setAnchor(null), HIDE_DELAY_MS);
      }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <ControlButton
        type="button"
        title={text('Add alert or order at this price')}
        data-testid="price-scale-quick-add"
        className="price-scale-quick-add__button"
        onClick={(event) => {
          const raw = seriesRef.current?.coordinateToPrice(anchor.paneY);
          if (typeof raw !== 'number' || !Number.isFinite(raw)) {
            return;
          }
          const rect = event.currentTarget.getBoundingClientRect();
          onOpen(raw, rect.left, rect.bottom + 2);
        }}
      >
        <Plus
          className="h-3 w-3"
          strokeWidth={2}
        />
      </ControlButton>
    </div>
  );
}
