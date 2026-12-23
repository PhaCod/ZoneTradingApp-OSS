import {
  ArrowLeftRight,
  CalendarDays,
  CandlestickChart,
  Clock3,
  Crosshair,
  Keyboard,
  Paintbrush,
  PanelRight,
  PencilRuler,
  Ruler,
  type LucideIcon,
} from 'lucide-react';
import { type ChartPreferences } from '../../../hooks/useChartPreferences.ts';
import { defaultPriceLineStyle } from '../../../../chart-style/price-lines.ts';
import { DEFAULT_TOOLBAR_TIMEFRAMES } from '../toolbar-timeframes/model.ts';

export type TabId =
  | 'chart'
  | 'timeframes'
  | 'canvas'
  | 'price'
  | 'crosshair'
  | 'trading'
  | 'drawings'
  | 'events'
  | 'time'
  | 'shortcuts'
  | 'design';

/** Keyboard overrides live in account preferences; reset clears them all. */
export const SHORTCUTS_TAB_ID: TabId = 'shortcuts';

/** Shown only to accounts with the global design permission; it has no reset patch. */
export const DESIGN_TAB_ID: TabId = 'design';

export const SETTINGS_TABS: Array<{
  id: TabId;
  label: string;
  icon: LucideIcon;
  description: string;
}> = [
  {
    id: 'chart',
    label: 'Chart',
    icon: CandlestickChart,
    description: 'Candles and line style.',
  },
  {
    id: 'timeframes',
    label: 'Timeframes',
    icon: Clock3,
    description: 'Choose which intervals appear on the toolbar.',
  },
  {
    id: 'canvas',
    label: 'Canvas',
    icon: Paintbrush,
    description: 'Background, volume and chart information.',
  },
  {
    id: 'price',
    label: 'Price lines',
    icon: PanelRight,
    description: 'Current price, quote lines and countdown.',
  },
  {
    id: 'crosshair',
    label: 'Crosshair',
    icon: Crosshair,
    description: 'Cursor guides and their colors.',
  },
  {
    id: 'trading',
    label: 'Trading',
    icon: ArrowLeftRight,
    description: 'Positions, orders and account levels.',
  },
  {
    id: 'drawings',
    label: 'Drawing tools',
    icon: PencilRuler,
    description: 'Placement and orientation of the drawing toolbar.',
  },
  {
    id: 'events',
    label: 'Sessions & news',
    icon: CalendarDays,
    description: 'Trading sessions and economic events.',
  },
  {
    id: 'time',
    label: 'Time zone',
    icon: Clock3,
    description: 'Time labels for all charts in your workspace.',
  },
  {
    id: 'shortcuts',
    label: 'Shortcuts',
    icon: Keyboard,
    description: 'Keyboard shortcuts for charts, drawing tools and replay.',
  },
  {
    id: 'design',
    label: 'Design',
    icon: Ruler,
    description: 'Interface radius and text size for every ZoneTrading user.',
  },
];

export const RESET_BY_TAB: Partial<Record<TabId, Partial<ChartPreferences>>> = {
  timeframes: { toolbarTimeframes: DEFAULT_TOOLBAR_TIMEFRAMES },
  time: { timeZone: 'UTC', extendTimeScale: true },
  chart: {
    showWicks: true,
    showCandleBorders: true,
    candleUpColor: '',
    candleDownColor: '',
    candleUpWickColor: '',
    candleDownWickColor: '',
    candleUpBorderColor: '',
    candleDownBorderColor: '',
    colorChartLine: '',
    chartLineWidth: '2',
    bubbleSettings: '{}',
    footprintSettings: '{}',
  },
  canvas: {
    showVolume: true,
    showGrid: false,
    showWatermark: false,
    showOhlcLegend: false,
    showSymbolTimeframe: false,
    showBidAskSpread: false,
    colorBackground: '',
    colorGrid: '',
    colorScaleText: '',
  },
  price: {
    ...defaultPriceLineStyle,
    showBidLine: false,
    showAskLine: false,
    showCountdown: true,
    colorBidLine: '',
    colorAskLine: '',
    colorCurrentPriceLine: '',
    colorCurrentPriceBg: '',
    colorCurrentPriceText: '',
    colorCurrentPriceCountdown: '',
    currentPriceLabelFontSize: '11',
    currentPriceCountdownFontSize: '',
    currentPriceCountdownPaddingTop: '1.5',
    currentPriceLabelWidth: '92',
    currentPriceLabelMarginRight: '4',
    currentPriceLabelGap: '4',
    currentPriceLabelPaddingLeft: '6',
    currentPriceLabelPaddingRight: '6',
    currentPriceLabelPaddingY: '3',
    currentPriceCountdownPosition: 'left',
    priceScaleDecimals: 'auto',
  },
  crosshair: {
    showCrosshairVertical: true,
    showCrosshairHorizontal: true,
    colorCrosshair: '',
    colorCrosshairCursor: '',
    colorCrosshairVertical: '',
    colorCrosshairHorizontal: '',
    colorCrosshairTimeLabelBg: '',
    colorCrosshairTimeLabelText: '',
    crosshairTimeLabelFontSize: '11',
    crosshairTimeLabelMarginBottom: '4',
  },
  trading: {
    overlayPositionsOnChart: true,
    colorPositionLong: '',
    colorPositionShort: '',
    colorOrderLine: '',
    colorTpLine: '',
    colorSlLine: '',
    orderLevelLabelMarginLeft: '8',
    challengeOverlay: false,
    challengeDailyLossLine: false,
    challengeMaxDrawdownLine: false,
    challengeProfitTargetLine: false,
  },
  drawings: {
    drawingToolbarOrientation: 'horizontal',
    drawingToolbarStick: true,
    drawingToolbarGrouped: true,
    drawingToolbarDock: 'bottom',
  },
};
