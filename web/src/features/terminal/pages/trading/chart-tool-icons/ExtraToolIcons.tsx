import { glyph } from './ChartToolIcons.tsx';

// Glyphs for the geometry-defined tools; each sketches the object it draws.
const dot = (x: number, y: number) => (
  <circle
    cx={x}
    cy={y}
    r="1.6"
    fill="var(--card, #fff)"
  />
);

export const InfoLineIcon = glyph(
  'InfoLine',
  <>
    <path d="M3 19 15 7" />
    <rect
      x="15"
      y="9"
      width="7"
      height="6"
      rx="1"
    />
    {dot(3, 19)}
    {dot(15, 7)}
  </>,
);

export const TrendAngleIcon = glyph(
  'TrendAngle',
  <>
    <path d="M3 19 19 5M3 19h18" />
    <path d="M10 19a7 7 0 0 0-2-5" />
    {dot(3, 19)}
  </>,
);

export const HorizontalRayIcon = glyph(
  'HorizontalRay',
  <>
    <path d="M6 12h16" />
    {dot(6, 12)}
  </>,
);

export const CrossLineIcon = glyph(
  'CrossLine',
  <>
    <path d="M2 12h20M12 2v20" />
    {dot(12, 12)}
  </>,
);

export const FlatTopBottomIcon = glyph(
  'FlatTopBottom',
  <>
    <path d="M3 17 21 7M3 19h18" />
    {dot(3, 17)}
    {dot(21, 7)}
  </>,
);

export const DisjointChannelIcon = glyph(
  'DisjointChannel',
  <>
    <path d="M3 15 21 7M3 9l18 10" />
  </>,
);

export const RegressionTrendIcon = glyph(
  'RegressionTrend',
  <>
    <path d="M3 13 21 5M3 19l18-8" />
    <path
      d="M3 16 21 8"
      strokeDasharray="2 2"
    />
  </>,
);

export const PitchforkIcon = glyph(
  'Pitchfork',
  <>
    <path d="M3 13 21 12M10 6l11 0M10 20l11-1M10 6v14" />
    {dot(3, 13)}
  </>,
);

export const SchiffPitchforkIcon = glyph(
  'SchiffPitchfork',
  <>
    <path d="M6 12h15M10 6h11M10 18h11M10 6v12" />
    <path
      d="M3 17l3-5"
      strokeDasharray="2 2"
    />
  </>,
);

export const ModifiedSchiffIcon = glyph(
  'ModifiedSchiffPitchfork',
  <>
    <path d="M7 13 21 11M11 6h10M11 18h10M11 6v12" />
    <path
      d="M3 18l4-5"
      strokeDasharray="2 2"
    />
  </>,
);

export const FibChannelIcon = glyph(
  'FibChannel',
  <>
    <path d="M3 9 21 3M3 14 21 8M3 19l18-6" />
  </>,
);

export const FibTimeZoneIcon = glyph(
  'FibTimeZone',
  <>
    <path d="M3 3v18M6 3v18M9 3v18M14 3v18M21 3v18" />
  </>,
);

export const FibSpeedFanIcon = glyph(
  'FibSpeedFan',
  <>
    <path d="M3 21 21 3M3 21 21 9M3 21l18-4M3 21 15 3" />
  </>,
);

export const FibCirclesIcon = glyph(
  'FibCircles',
  <>
    <circle
      cx="12"
      cy="12"
      r="3"
    />
    <circle
      cx="12"
      cy="12"
      r="6"
    />
    <circle
      cx="12"
      cy="12"
      r="9.5"
    />
  </>,
);

export const FibArcsIcon = glyph(
  'FibArcs',
  <>
    <path d="M14 21a5 5 0 0 1 5-5M9 21a10 10 0 0 1 10-10M4 21A15 15 0 0 1 19 6" />
  </>,
);

export const GannBoxIcon = glyph(
  'GannBox',
  <>
    <rect
      x="3"
      y="3"
      width="18"
      height="18"
      rx="1"
    />
    <path d="M3 9h18M3 15h18M9 3v18M15 3v18" />
  </>,
);

export const GannSquareIcon = glyph(
  'GannSquare',
  <>
    <rect
      x="3"
      y="3"
      width="18"
      height="18"
      rx="1"
    />
    <path d="M3 21 21 3M3 3l18 18" />
  </>,
);

export const GannFanIcon = glyph(
  'GannFan',
  <>
    <path d="M3 21 21 3M3 21 21 12M3 21l18-3M3 21 12 3M3 21 6 3" />
  </>,
);

export const CyclicLinesIcon = glyph(
  'CyclicLines',
  <>
    <path d="M4 3v18M10 3v18M16 3v18M22 3v18" />
  </>,
);

export const TimeCyclesIcon = glyph(
  'TimeCycles',
  <>
    <path d="M2 17a5 5 0 0 1 10 0 5 5 0 0 1 10 0M2 17h20" />
  </>,
);

export const SineLineIcon = glyph(
  'SineLine',
  <>
    <path d="M2 12c2.5-8 5-8 7.5 0s5 8 7.5 0 3-6 5-4" />
  </>,
);

export const DateRangeIcon = glyph(
  'DateRange',
  <>
    <path d="M4 4v16M20 4v16M6 12h12m-3-3 3 3-3 3" />
  </>,
);

export const PriceRangeIcon = glyph(
  'PriceRange',
  <>
    <path d="M4 4h16M4 20h16M12 6v12m-3-3 3 3 3-3" />
  </>,
);

export const DatePriceRangeIcon = glyph(
  'DatePriceRange',
  <>
    <rect
      x="3"
      y="3"
      width="18"
      height="18"
      rx="1"
    />
    <path d="M6 12h12M12 6v12" />
  </>,
);

export const CircleShapeIcon = glyph(
  'CircleShape',
  <>
    <circle
      cx="12"
      cy="12"
      r="9"
    />
    {dot(12, 12)}
  </>,
);

export const RotatedRectangleIcon = glyph(
  'RotatedRectangle',
  <>
    <path d="m3 14 8-11 10 7-8 11z" />
  </>,
);

export const ArcIcon = glyph(
  'Arc',
  <>
    <path d="M3 19C5 8 19 8 21 19" />
    {dot(3, 19)}
    {dot(21, 19)}
  </>,
);

export const CurveIcon = glyph(
  'Curve',
  <>
    <path d="M3 19C8 2 16 22 21 5" />
  </>,
);

export const ArrowMarkerIcon = glyph(
  'ArrowMarker',
  <>
    <path
      d="M4 18 14 8l-2-2h8v8l-2-2L8 22z"
      fill="currentColor"
      opacity=".25"
    />
    <path d="M4 18 14 8l-2-2h8v8l-2-2L8 22z" />
  </>,
);

export const ArrowMarkUpIcon = glyph(
  'ArrowMarkUp',
  <>
    <path d="m12 3 7 8h-4v9H9v-9H5z" />
  </>,
);

export const ArrowMarkDownIcon = glyph(
  'ArrowMarkDown',
  <>
    <path d="m12 21 7-8h-4V4H9v9H5z" />
  </>,
);

export const CalloutIcon = glyph(
  'Callout',
  <>
    <rect
      x="9"
      y="3"
      width="12"
      height="8"
      rx="1.5"
    />
    <path d="M3 20 11 11" />
  </>,
);

export const PriceLabelIcon = glyph(
  'PriceLabel',
  <>
    <path d="M4 7h13l4 5-4 5H4z" />
    <path d="M8 12h5" />
  </>,
);

export const FlagMarkIcon = glyph(
  'FlagMark',
  <>
    <path d="M6 21V3" />
    <path d="M6 4h12l-3 4 3 4H6" />
  </>,
);

export const SignpostIcon = glyph(
  'Signpost',
  <>
    <path d="M12 22V11" />
    <rect
      x="4"
      y="3"
      width="16"
      height="8"
      rx="2"
    />
  </>,
);

export const CommentIcon = glyph(
  'Comment',
  <>
    <path d="M4 4h16v11H10l-5 5v-5H4z" />
  </>,
);

const pattern = (name: string, points: string) =>
  glyph(
    name,
    <>
      <polyline points={points} />
      {points.split(' ').map((p) => {
        const [x, y] = p.split(',').map(Number);

        return (
          <circle
            key={p}
            cx={x}
            cy={y}
            r="1.3"
            fill="var(--card, #fff)"
          />
        );
      })}
    </>,
  );

export const XabcdIcon = pattern('XABCD', '2,20 7,5 11,14 16,8 22,19');
export const CypherIcon = pattern('Cypher', '2,18 7,6 11,13 17,3 22,16');
export const AbcdIcon = pattern('ABCD', '3,19 9,6 15,14 21,4');
export const TrianglePatternIcon = pattern('TrianglePattern', '3,4 9,19 15,8 21,15');
export const ThreeDrivesIcon = pattern('ThreeDrives', '2,21 6,14 9,17 13,9 16,12 21,3');

export const BrushIcon = glyph(
  'Brush',
  <>
    <path d="M3 17c3-6 5 2 8-3s4-6 7-4" />
    <path d="m17 4 3 3-5 5-3-3Z" />
  </>,
);

export const HighlighterIcon = glyph(
  'Highlighter',
  <>
    <path
      d="M3 18c4-3 8-3 12-6"
      strokeWidth={4}
      opacity={0.35}
    />
    <path d="m14 4 5 5-6 6-5-5Z" />
    <path d="m8 10-2 6 4-1" />
  </>,
);

export const PolylineIcon = glyph(
  'Polyline',
  <>
    <path d="M4 18 7 6l8 4 5-3-2 11Z" />
    {dot(4, 18)}
    {dot(7, 6)}
    {dot(15, 10)}
    {dot(20, 7)}
    {dot(18, 18)}
  </>,
);

export const InsidePitchforkIcon = glyph(
  'InsidePitchfork',
  <>
    <path d="M3 13h18M9 7l12 0M9 19h12" />
    <path
      d="M12 10h9M12 16h9"
      strokeDasharray="2 2"
    />
    <path d="M9 7v12" />
    {dot(3, 13)}
  </>,
);

export const FibSpiralIcon = glyph(
  'FibSpiral',
  <>
    <path d="M12 12a1.5 1.5 0 0 1 2 2 3 3 0 0 1-4 1 4.5 4.5 0 0 1-1-6 7 7 0 0 1 9 0 9 9 0 0 1 1 11" />
    {dot(12, 12)}
  </>,
);

export const FibWedgeIcon = glyph(
  'FibWedge',
  <>
    <path d="M3 20 20 6M3 20h18" />
    <path d="M9 20a6 6 0 0 0-1.5-4M14 20a11 11 0 0 0-2.5-7.5" />
    {dot(3, 20)}
  </>,
);

export const ForecastIcon = glyph(
  'Forecast',
  <>
    <path
      d="M4 17h14"
      strokeDasharray="2 2"
    />
    <path d="M4 17 18 7" />
    <circle
      cx="4"
      cy="17"
      r="2"
    />
    <circle
      cx="18"
      cy="7"
      r="2"
    />
  </>,
);

export const ProjectionIcon = glyph(
  'Projection',
  <>
    <path d="M3 19 11 5l9 9Z" />
    {dot(3, 19)}
    {dot(11, 5)}
    {dot(20, 14)}
  </>,
);

export const BarsPatternIcon = glyph(
  'BarsPattern',
  <>
    <path d="M5 6v10M9 8v8M13 5v9" />
    <path
      d="M16 9v10M20 11v8"
      strokeDasharray="2 1.5"
    />
  </>,
);

export const AnchoredVwapIcon = glyph(
  'AnchoredVwap',
  <>
    <path d="M4 18c3-1 4-6 7-6s4 3 6 2 3-4 4-5" />
    <path d="M4 20v-6" />
    {dot(4, 18)}
  </>,
);

export const FixedRangeVolumeProfileIcon = glyph(
  'FixedRangeVolumeProfile',
  <>
    <path d="M4 3v18M20 3v18" />
    <path d="M4 6h5M4 9h9M4 12h12M4 15h7M4 18h4" />
  </>,
);

export const AnchoredVolumeProfileIcon = glyph(
  'AnchoredVolumeProfile',
  <>
    <path d="M4 3v18" />
    <path d="M4 6h5M4 9h9M4 12h14M4 15h8M4 18h4" />
    {dot(4, 21)}
  </>,
);
