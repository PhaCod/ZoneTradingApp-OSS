import type { CandlestickData, IChartApi, Time } from 'lightweight-charts';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import {
  isPreferenceObject,
  useTerminalPreference,
  type PreferenceObject,
} from '../../integration/accountPreferences.ts';
import {
  useEconomicCalendar,
  type EconomicCalendarEvent,
} from '../../services/queries.ts';
import { normalizeNewsOverlayConfig, type NewsOverlayConfig } from './constants.ts';
import { extractCurrencies } from './utils.ts';

// ── Types ────────────────────────────────────────────────────

export interface NewsPopupState {
  event: EconomicCalendarEvent;
  x: number;
  y: number;
}

/** One clickable chart marker; rendered by NewsOverlay with shared UI. */
export interface NewsMarker {
  key: string;
  x: number;
  color: string;
  event: EconomicCalendarEvent;
}

export interface UseNewsOverlayReturn {
  newsMarkers: NewsMarker[];
  newsConfig: NewsOverlayConfig;
  setNewsConfig: Dispatch<SetStateAction<NewsOverlayConfig>>;
  showNewsConfigDialog: boolean;
  setShowNewsConfigDialog: Dispatch<SetStateAction<boolean>>;
  newsPopup: NewsPopupState | null;
  setNewsPopup: Dispatch<SetStateAction<NewsPopupState | null>>;
}

// ── Hook ─────────────────────────────────────────────────────

export function useNewsOverlay(
  containerRef: RefObject<HTMLDivElement | null>,
  chartRef: RefObject<IChartApi | null>,
  selectedSymbol: string,
  isDark: boolean,
  chartData: CandlestickData<Time>[],
): UseNewsOverlayReturn {
  // The overlay config is an account preference shared by every workspace/device.
  const [storedConfig, setStoredConfig] = useTerminalPreference<PreferenceObject | null>(
    'news',
    'overlayConfig',
    null,
    isPreferenceObject,
  );
  const newsConfig = useMemo(
    () => normalizeNewsOverlayConfig(storedConfig),
    [storedConfig],
  );
  const latestConfig = useRef(newsConfig);
  latestConfig.current = newsConfig;
  const setNewsConfig = useCallback<Dispatch<SetStateAction<NewsOverlayConfig>>>(
    (next) => {
      const resolved = normalizeNewsOverlayConfig(
        typeof next === 'function' ? next(latestConfig.current) : next,
      );
      latestConfig.current = resolved;
      setStoredConfig({ ...resolved } as unknown as PreferenceObject);
    },
    [setStoredConfig],
  );
  const [showNewsConfigDialog, setShowNewsConfigDialog] = useState(false);
  const [newsPopup, setNewsPopup] = useState<NewsPopupState | null>(null);
  const newsMarkersRef = useRef<HTMLDivElement[]>([]);
  const [newsMarkers, setNewsMarkers] = useState<NewsMarker[]>([]);
  const markerSignature = useRef('');
  const publishMarkers = useCallback((next: NewsMarker[]) => {
    const signature = next.map((m) => `${m.key}@${Math.round(m.x)}:${m.color}`).join('|');
    if (signature !== markerSignature.current) {
      markerSignature.current = signature;
      setNewsMarkers(next);
    }
  }, []);

  // Extract currency pair from symbol
  const symbolCurrencies = useMemo(
    () => extractCurrencies(selectedSymbol),
    [selectedSymbol],
  );
  const { data: rawCalendarData } = useEconomicCalendar(symbolCurrencies);

  // Filter events based on config
  const calendarEvents = useMemo(() => {
    if (!newsConfig.enabled) {
      return [];
    }
    const now = Date.now();

    return (rawCalendarData || []).filter((e: EconomicCalendarEvent) => {
      if (e.impact === 'high' && !newsConfig.showHigh) {
        return false;
      }
      if (e.impact === 'medium' && !newsConfig.showMedium) {
        return false;
      }
      if (e.impact === 'low' && !newsConfig.showLow) {
        return false;
      }
      const eventTime = new Date(e.time).getTime();
      if (eventTime < now && !newsConfig.showPast) {
        return false;
      }
      if (eventTime > now && !newsConfig.showFuture) {
        return false;
      }

      return true;
    });
  }, [rawCalendarData, newsConfig]);

  // Render news markers on chart (vertical lines + flag icons)
  useEffect(() => {
    const container = containerRef.current;
    const chart = chartRef.current;
    if (!container || !chart || !newsConfig.enabled || calendarEvents.length === 0) {
      newsMarkersRef.current.forEach((el) => el.remove());
      newsMarkersRef.current = [];
      publishMarkers([]);

      return;
    }

    newsMarkersRef.current.forEach((el) => el.remove());
    newsMarkersRef.current = [];

    const timeScale = chart.timeScale();
    // Sub-pixel widths (e.g. 0.5) render as a 1px line with proportionally less
    // opacity, which stays visible and crisp on every device pixel ratio.
    const lineWidth = Math.max(1, newsConfig.lineWidth);
    const lineAlpha = (newsConfig.lineOpacity / 100) * Math.min(1, newsConfig.lineWidth);

    const hexToRgba = (hex: string, alpha: number) => {
      const r = parseInt(hex.slice(1, 3), 16);
      const g = parseInt(hex.slice(3, 5), 16);
      const b = parseInt(hex.slice(5, 7), 16);

      return `rgba(${r},${g},${b},${alpha})`;
    };

    const impactColor = (impact: string) => {
      if (impact === 'high') {
        return newsConfig.lineColor;
      }
      if (impact === 'medium') {
        return newsConfig.mediumColor;
      }

      return newsConfig.lowColor;
    };

    const lineBackground = (color: string) => {
      const stroke = hexToRgba(color, lineAlpha);
      if (newsConfig.lineStyle === 'solid') {
        return stroke;
      }
      const [dash, gap] =
        newsConfig.lineStyle === 'dotted'
          ? [lineWidth, lineWidth * 2]
          : [lineWidth * 4 + 1, lineWidth * 3 + 1];

      return `repeating-linear-gradient(to bottom, ${stroke} 0px, ${stroke} ${dash}px, transparent ${dash}px, transparent ${dash + gap}px)`;
    };

    const renderMarkers = () => {
      newsMarkersRef.current.forEach((el) => el.remove());
      newsMarkersRef.current = [];
      const markers: NewsMarker[] = [];

      const containerRect = container.getBoundingClientRect();

      for (const ev of calendarEvents) {
        const eventTimeSec = Math.floor(new Date(ev.time).getTime() / 1000);
        const x = timeScale.timeToCoordinate(
          eventTimeSec as Parameters<typeof timeScale.timeToCoordinate>[0],
        );
        if (x === null || x < 0 || x > containerRect.width) {
          continue;
        }

        const color = impactColor(ev.impact);

        if (newsConfig.showLines) {
          const line = document.createElement('div');
          line.style.position = 'absolute';
          line.style.left = `${x - lineWidth / 2}px`;
          line.style.top = '0';
          line.style.bottom = '28px';
          line.style.width = `${lineWidth}px`;
          line.style.background = lineBackground(color);
          line.style.pointerEvents = 'none';
          line.style.zIndex = '5';
          container.appendChild(line);
          newsMarkersRef.current.push(line);
        }

        if (!newsConfig.showMarkers) {
          continue;
        }

        markers.push({
          key: `${ev.time}:${ev.currency}:${ev.event}`,
          x,
          color,
          event: ev,
        });
      }
      publishMarkers(markers);
    };

    renderMarkers();

    const onVisibleRangeChange = () => renderMarkers();
    timeScale.subscribeVisibleLogicalRangeChange(onVisibleRangeChange);

    const resizeObserver = new ResizeObserver(() => renderMarkers());
    resizeObserver.observe(container);

    return () => {
      timeScale.unsubscribeVisibleLogicalRangeChange(onVisibleRangeChange);
      resizeObserver.disconnect();
      newsMarkersRef.current.forEach((el) => el.remove());
      newsMarkersRef.current = [];
      publishMarkers([]);
    };
    // chartRef/containerRef are stable refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calendarEvents, newsConfig, isDark, chartData]);

  // Close news popup when clicking elsewhere
  useEffect(() => {
    if (!newsPopup) {
      return;
    }
    const handleClick = () => setNewsPopup(null);
    window.addEventListener('click', handleClick);

    return () => window.removeEventListener('click', handleClick);
  }, [newsPopup]);

  return {
    newsMarkers,
    newsConfig,
    setNewsConfig,
    showNewsConfigDialog,
    setShowNewsConfigDialog,
    newsPopup,
    setNewsPopup,
  };
}
