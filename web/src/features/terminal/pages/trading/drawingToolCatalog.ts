import {
  ArrowUpRight,
  Circle,
  Ruler,
  Square,
  Triangle,
  Type,
  Waypoints,
} from 'lucide-react';
import { ELLIOTT_PATTERNS } from '../../lib/chart-plugins/drawing-tools/elliott.ts';
import {
  CHART_PATTERNS,
  HEAD_AND_SHOULDERS,
} from '../../lib/chart-plugins/drawing-tools/pathPatterns.ts';
import {
  ElliottCorrectionIcon,
  ElliottDoubleComboIcon,
  ElliottImpulseIcon,
  ElliottTriangleIcon,
  ElliottTripleComboIcon,
  ExtendedLineIcon,
  FibExtensionIcon,
  FibRetracementIcon,
  HeadAndShouldersIcon,
  HorizontalLineIcon,
  LongPositionIcon,
  NoteIcon,
  ParallelChannelIcon,
  PriceNoteIcon,
  RayIcon,
  ShortPositionIcon,
  TrendLineIcon,
  VerticalLineIcon,
  type DrawingIcon,
} from './chart-tool-icons/ChartToolIcons.tsx';
import {
  AbcdIcon,
  AnchoredVolumeProfileIcon,
  AnchoredVwapIcon,
  BarsPatternIcon,
  BrushIcon,
  FibSpiralIcon,
  FibWedgeIcon,
  FixedRangeVolumeProfileIcon,
  ForecastIcon,
  HighlighterIcon,
  InsidePitchforkIcon,
  PolylineIcon,
  ProjectionIcon,
  ArcIcon,
  ArrowMarkDownIcon,
  ArrowMarkerIcon,
  ArrowMarkUpIcon,
  CalloutIcon,
  CircleShapeIcon,
  CommentIcon,
  CrossLineIcon,
  CurveIcon,
  CyclicLinesIcon,
  CypherIcon,
  DatePriceRangeIcon,
  DateRangeIcon,
  DisjointChannelIcon,
  FibArcsIcon,
  FibChannelIcon,
  FibCirclesIcon,
  FibSpeedFanIcon,
  FibTimeZoneIcon,
  FlagMarkIcon,
  FlatTopBottomIcon,
  GannBoxIcon,
  GannFanIcon,
  GannSquareIcon,
  HorizontalRayIcon,
  InfoLineIcon,
  ModifiedSchiffIcon,
  PitchforkIcon,
  PriceLabelIcon,
  PriceRangeIcon,
  RegressionTrendIcon,
  RotatedRectangleIcon,
  SchiffPitchforkIcon,
  SignpostIcon,
  SineLineIcon,
  ThreeDrivesIcon,
  TimeCyclesIcon,
  TrendAngleIcon,
  TrianglePatternIcon,
  XabcdIcon,
} from './chart-tool-icons/ExtraToolIcons.tsx';
import type { DrawingTool } from './constants.ts';

export interface DrawingToolMeta {
  tool: DrawingTool;
  icon: DrawingIcon;
  label: string;
  /** Fixed hint only; rebindable tool chords come from the keyboard-shortcut store. */
  shortcut?: string;
}

export interface DrawingToolGroup {
  id: string;
  icon: DrawingIcon;
  label: string;
  tools: DrawingToolMeta[];
  /** Keep variants in their parent menu even when the rest of the rail expands. */
  alwaysGrouped?: boolean;
}

// Keep the rail and the toolbar menu in the same order and vocabulary. Groups
// follow TradingView's toolbar: lines, channels, Fibonacci/Gann, patterns,
// forecasting/measurement, shapes and annotation.
export const DRAWING_TOOL_GROUPS: DrawingToolGroup[] = [
  {
    id: 'lines',
    icon: TrendLineIcon,
    label: 'Lines',
    tools: [
      { tool: 'trendline', icon: TrendLineIcon, label: 'Trend Line' },
      { tool: 'ray', icon: RayIcon, label: 'Ray' },
      { tool: 'info-line', icon: InfoLineIcon, label: 'Info Line' },
      { tool: 'extended', icon: ExtendedLineIcon, label: 'Extended Line' },
      { tool: 'trend-angle', icon: TrendAngleIcon, label: 'Trend Angle' },
      {
        tool: 'horizontal',
        icon: HorizontalLineIcon,
        label: 'Horizontal Line',
      },
      { tool: 'horizontal-ray', icon: HorizontalRayIcon, label: 'Horizontal Ray' },
      { tool: 'vertical', icon: VerticalLineIcon, label: 'Vertical Line' },
      { tool: 'cross-line', icon: CrossLineIcon, label: 'Cross Line' },
    ],
  },
  {
    id: 'channels',
    icon: ParallelChannelIcon,
    label: 'Channels and pitchforks',
    alwaysGrouped: true,
    tools: [
      { tool: 'channel', icon: ParallelChannelIcon, label: 'Parallel Channel' },
      { tool: 'regression-trend', icon: RegressionTrendIcon, label: 'Regression Trend' },
      { tool: 'flat-top-bottom', icon: FlatTopBottomIcon, label: 'Flat Top/Bottom' },
      { tool: 'disjoint-channel', icon: DisjointChannelIcon, label: 'Disjoint Channel' },
      { tool: 'pitchfork', icon: PitchforkIcon, label: 'Pitchfork' },
      { tool: 'schiff-pitchfork', icon: SchiffPitchforkIcon, label: 'Schiff Pitchfork' },
      {
        tool: 'modified-schiff-pitchfork',
        icon: ModifiedSchiffIcon,
        label: 'Modified Schiff Pitchfork',
      },
      { tool: 'inside-pitchfork', icon: InsidePitchforkIcon, label: 'Inside Pitchfork' },
    ],
  },
  {
    id: 'fib',
    icon: FibRetracementIcon,
    label: 'Fibonacci and Gann tools',
    alwaysGrouped: true,
    tools: [
      {
        tool: 'fibonacci',
        icon: FibRetracementIcon,
        label: 'Fib Retracement',
      },
      {
        tool: 'fibextension',
        icon: FibExtensionIcon,
        label: 'Trend-Based Fib Extension',
      },
      { tool: 'fib-channel', icon: FibChannelIcon, label: 'Fib Channel' },
      { tool: 'fib-time-zone', icon: FibTimeZoneIcon, label: 'Fib Time Zone' },
      { tool: 'fib-speed-fan', icon: FibSpeedFanIcon, label: 'Fib Speed Resistance Fan' },
      { tool: 'fib-circles', icon: FibCirclesIcon, label: 'Fib Circles' },
      { tool: 'fib-spiral', icon: FibSpiralIcon, label: 'Fib Spiral' },
      { tool: 'fib-arcs', icon: FibArcsIcon, label: 'Fib Speed Resistance Arcs' },
      { tool: 'fib-wedge', icon: FibWedgeIcon, label: 'Fib Wedge' },
      { tool: 'gann-box', icon: GannBoxIcon, label: 'Gann Box' },
      { tool: 'gann-square', icon: GannSquareIcon, label: 'Gann Square' },
      { tool: 'gann-fan', icon: GannFanIcon, label: 'Gann Fan' },
    ],
  },
  {
    id: 'patterns',
    icon: XabcdIcon,
    label: 'Patterns',
    alwaysGrouped: true,
    tools: [
      { tool: 'xabcd', icon: XabcdIcon, label: CHART_PATTERNS.xabcd.label },
      { tool: 'cypher', icon: CypherIcon, label: CHART_PATTERNS.cypher.label },
      {
        tool: 'head-and-shoulders',
        icon: HeadAndShouldersIcon,
        label: HEAD_AND_SHOULDERS.label,
      },
      { tool: 'abcd', icon: AbcdIcon, label: CHART_PATTERNS.abcd.label },
      {
        tool: 'triangle-pattern',
        icon: TrianglePatternIcon,
        label: CHART_PATTERNS['triangle-pattern'].label,
      },
      {
        tool: 'three-drives',
        icon: ThreeDrivesIcon,
        label: CHART_PATTERNS['three-drives'].label,
      },
      {
        tool: 'elliott-impulse',
        icon: ElliottImpulseIcon,
        label: ELLIOTT_PATTERNS.impulse.label,
      },
      {
        tool: 'elliott-correction',
        icon: ElliottCorrectionIcon,
        label: ELLIOTT_PATTERNS.correction.label,
      },
      {
        tool: 'elliott-triangle',
        icon: ElliottTriangleIcon,
        label: ELLIOTT_PATTERNS.triangle.label,
      },
      {
        tool: 'elliott-double-combo',
        icon: ElliottDoubleComboIcon,
        label: ELLIOTT_PATTERNS['double-combo'].label,
      },
      {
        tool: 'elliott-triple-combo',
        icon: ElliottTripleComboIcon,
        label: ELLIOTT_PATTERNS['triple-combo'].label,
      },
      { tool: 'cyclic-lines', icon: CyclicLinesIcon, label: 'Cyclic Lines' },
      { tool: 'time-cycles', icon: TimeCyclesIcon, label: 'Time Cycles' },
      { tool: 'sine-line', icon: SineLineIcon, label: 'Sine Line' },
    ],
  },
  {
    id: 'trade',
    icon: LongPositionIcon,
    label: 'Prediction and measurement',
    alwaysGrouped: true,
    tools: [
      { tool: 'long-position', icon: LongPositionIcon, label: 'Long Position' },
      { tool: 'short-position', icon: ShortPositionIcon, label: 'Short Position' },
      { tool: 'forecast', icon: ForecastIcon, label: 'Forecast' },
      { tool: 'bars-pattern', icon: BarsPatternIcon, label: 'Bars Pattern' },
      { tool: 'projection', icon: ProjectionIcon, label: 'Projection' },
      { tool: 'anchored-vwap', icon: AnchoredVwapIcon, label: 'Anchored VWAP' },
      {
        tool: 'fixed-range-volume-profile',
        icon: FixedRangeVolumeProfileIcon,
        label: 'Fixed Range Volume Profile',
      },
      {
        tool: 'anchored-volume-profile',
        icon: AnchoredVolumeProfileIcon,
        label: 'Anchored Volume Profile',
      },
      { tool: 'price-range', icon: PriceRangeIcon, label: 'Price Range' },
      { tool: 'date-range', icon: DateRangeIcon, label: 'Date Range' },
      {
        tool: 'date-price-range',
        icon: DatePriceRangeIcon,
        label: 'Date and Price Range',
      },
      { tool: 'measure', icon: Ruler, label: 'Measure', shortcut: 'Shift' },
    ],
  },
  {
    id: 'shapes',
    icon: Square,
    label: 'Geometric shapes',
    tools: [
      { tool: 'brush', icon: BrushIcon, label: 'Brush' },
      { tool: 'highlighter', icon: HighlighterIcon, label: 'Highlighter' },
      { tool: 'rectangle', icon: Square, label: 'Rectangle' },
      {
        tool: 'rotated-rectangle',
        icon: RotatedRectangleIcon,
        label: 'Rotated Rectangle',
      },
      { tool: 'path', icon: Waypoints, label: 'Path' },
      { tool: 'polyline', icon: PolylineIcon, label: 'Polyline' },
      { tool: 'circle', icon: CircleShapeIcon, label: 'Circle' },
      { tool: 'ellipse', icon: Circle, label: 'Ellipse' },
      { tool: 'triangle', icon: Triangle, label: 'Triangle' },
      { tool: 'arc', icon: ArcIcon, label: 'Arc' },
      { tool: 'curve', icon: CurveIcon, label: 'Curve' },
      { tool: 'arrow', icon: ArrowUpRight, label: 'Arrow' },
      { tool: 'arrow-marker', icon: ArrowMarkerIcon, label: 'Arrow Marker' },
      { tool: 'arrow-mark-up', icon: ArrowMarkUpIcon, label: 'Arrow Mark Up' },
      { tool: 'arrow-mark-down', icon: ArrowMarkDownIcon, label: 'Arrow Mark Down' },
    ],
  },
  {
    id: 'text',
    icon: Type,
    label: 'Annotation',
    tools: [
      { tool: 'text', icon: Type, label: 'Text' },
      { tool: 'note', icon: NoteIcon, label: 'Note' },
      { tool: 'price-note', icon: PriceNoteIcon, label: 'Price Note' },
      { tool: 'callout', icon: CalloutIcon, label: 'Callout' },
      { tool: 'comment', icon: CommentIcon, label: 'Comment' },
      { tool: 'price-label', icon: PriceLabelIcon, label: 'Price Label' },
      { tool: 'signpost', icon: SignpostIcon, label: 'Signpost' },
      { tool: 'flag-mark', icon: FlagMarkIcon, label: 'Flag Mark' },
    ],
  },
];

/** Every selectable tool once, in catalog order (favorites, float menu). */
export const ALL_DRAWING_TOOLS: DrawingToolMeta[] = DRAWING_TOOL_GROUPS.flatMap(
  (group) => group.tools,
);

function findTool(tool: string): DrawingToolMeta | undefined {
  for (const group of DRAWING_TOOL_GROUPS) {
    const match = group.tools.find((entry) => entry.tool === tool);
    if (match) {
      return match;
    }
  }

  return undefined;
}

/** Display name for any tool/drawing type (object tree, settings titles). */
export const drawingToolLabel = (tool: string) => findTool(tool)?.label;

/** Icon for any tool/drawing type (object tree). */
export const drawingToolIcon = (tool: string) => findTool(tool)?.icon;
