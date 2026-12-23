import type {
  ChartPathPattern,
  DrawingLine,
  DrawingTool,
} from '../../../pages/trading/constants.ts';
import { ELLIOTT_PATTERNS, elliottPatternForTool } from './elliott.ts';
import type { Pt } from './geometry.ts';

export const HEAD_AND_SHOULDERS = {
  label: 'Head and Shoulders',
  labels: ['', 'Left Shoulder', '', 'Head', '', 'Right Shoulder', ''],
  coordinates: [
    'Start',
    'Left Shoulder',
    'Left Neckline',
    'Head',
    'Right Neckline',
    'Right Shoulder',
    'End',
  ],
} as const;

export interface ChartPatternDefinition {
  label: string;
  labels: readonly string[];
  coordinates: readonly string[];
  /** Pivot-index triangles filled with the drawing's fill colour. */
  fills?: ReadonlyArray<readonly [number, number, number]>;
  /** Dashed ratio connectors between pivot indices (harmonic legs). */
  connectors?: ReadonlyArray<readonly [number, number]>;
  neckline?: boolean;
}

const HARMONIC = {
  labels: ['X', 'A', 'B', 'C', 'D'],
  coordinates: ['X', 'A', 'B', 'C', 'D'],
  fills: [
    [0, 1, 2],
    [2, 3, 4],
  ],
  connectors: [
    [0, 2],
    [1, 3],
    [2, 4],
    [0, 4],
  ],
} as const;

export const CHART_PATTERNS: Record<ChartPathPattern, ChartPatternDefinition> = {
  'head-and-shoulders': { ...HEAD_AND_SHOULDERS, neckline: true },
  xabcd: { label: 'XABCD Pattern', ...HARMONIC },
  cypher: { label: 'Cypher Pattern', ...HARMONIC },
  abcd: {
    label: 'ABCD Pattern',
    labels: ['A', 'B', 'C', 'D'],
    coordinates: ['A', 'B', 'C', 'D'],
    connectors: [
      [0, 2],
      [1, 3],
    ],
  },
  'triangle-pattern': {
    label: 'Triangle Pattern',
    labels: ['A', 'B', 'C', 'D'],
    coordinates: ['A', 'B', 'C', 'D'],
    fills: [
      [0, 1, 2],
      [1, 2, 3],
    ],
  },
  'three-drives': {
    label: 'Three Drives Pattern',
    labels: ['', '1', 'A', '2', 'B', '3'],
    coordinates: ['Start', 'Drive 1', 'A', 'Drive 2', 'B', 'Drive 3'],
    connectors: [
      [1, 3],
      [3, 5],
    ],
  },
};

export const isChartPathPattern = (value: string): value is ChartPathPattern =>
  value in CHART_PATTERNS;

export function pathPattern(
  drawing: Pick<DrawingLine, 'pathPattern' | 'elliottPattern'>,
): ChartPatternDefinition | undefined {
  if (drawing.pathPattern && isChartPathPattern(drawing.pathPattern)) {
    return CHART_PATTERNS[drawing.pathPattern];
  }

  const wave = drawing.elliottPattern
    ? ELLIOTT_PATTERNS[drawing.elliottPattern]
    : undefined;

  return wave ? { ...wave, coordinates: wave.labels } : undefined;
}

export function pathPointCount(tool: DrawingTool): number | undefined {
  if (isChartPathPattern(tool)) {
    return CHART_PATTERNS[tool].labels.length;
  }
  const pattern = elliottPatternForTool(tool);

  return pattern ? ELLIOTT_PATTERNS[pattern].labels.length : undefined;
}
export const isPathTool = (tool: DrawingTool) =>
  tool === 'path' || tool === 'polyline' || !!pathPointCount(tool);

/** Brush/highlighter strokes are recorded while the pointer is held down. */
export const isFreehandTool = (tool: DrawingTool): tool is 'brush' | 'highlighter' =>
  tool === 'brush' || tool === 'highlighter';

export const isFreehandPath = (drawing: Pick<DrawingLine, 'pathKind'>) =>
  drawing.pathKind === 'brush' || drawing.pathKind === 'highlighter';

/** The two neckline pivots define a line across the pattern, also when inverted. */
export function patternNeckline(points: readonly Pt[]): { a: Pt; b: Pt } | undefined {
  if (points.length < 5) {
    return undefined;
  }
  const left = points[2]!;
  const right = points[4]!;
  const dx = right.x - left.x;
  if (Math.abs(dx) < 0.001) {
    return { a: left, b: right };
  }
  const slope = (right.y - left.y) / dx;
  const at = (point: Pt): Pt => ({ x: point.x, y: left.y + (point.x - left.x) * slope });

  return { a: at(points[0]!), b: at(points[points.length - 1]!) };
}
