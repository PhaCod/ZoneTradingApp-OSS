import type { ComponentType, ReactNode, SVGProps } from 'react';

export type DrawingIcon = ComponentType<SVGProps<SVGSVGElement>>;

export function glyph(name: string, paths: ReactNode): DrawingIcon {
  function Icon(props: SVGProps<SVGSVGElement>) {
    return (
      <svg
        viewBox="0 0 24 24"
        width="24"
        height="24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        {...props}
      >
        {paths}
      </svg>
    );
  }

  Icon.displayName = name;

  return Icon;
}

// Draw the chart objects themselves so similar tools remain distinguishable.
export const DrawingTemplateIcon = glyph(
  'DrawingTemplate',
  <>
    <rect
      x="3"
      y="3"
      width="6"
      height="6"
      rx="1"
    />
    <rect
      x="14"
      y="3"
      width="6"
      height="6"
      rx="1"
    />
    <rect
      x="3"
      y="14"
      width="6"
      height="6"
      rx="1"
    />
    <path d="M17 13v8m-4-4h8" />
  </>,
);

function waveGlyph(name: string, labels: string): DrawingIcon {
  const short = labels.length === 3;
  const points = short
    ? [
        [2, 20],
        [8, 10],
        [15, 17],
        [22, 8],
      ]
    : [
        [2, 20],
        [6, 12],
        [10, 17],
        [14, 8],
        [18, 13],
        [22, 4],
      ];

  return glyph(
    name,
    <>
      <polyline points={points.map((p) => p.join(',')).join(' ')} />
      {points.map(([x, y], i) => (
        <circle
          key={i}
          cx={x}
          cy={y}
          r="1.2"
          fill="var(--card, #fff)"
        />
      ))}
      {[0, 2, 4]
        .filter((i) => i < labels.length)
        .map((i) => (
          <text
            key={i}
            x={points[i + 1]![0]}
            y={points[i + 1]![1]! - 3}
            fill="currentColor"
            stroke="none"
            fontSize="5"
            fontFamily="Arial"
            textAnchor="middle"
          >
            {labels[i]}
          </text>
        ))}
    </>,
  );
}

export const ElliottImpulseIcon = waveGlyph('ElliottImpulse', '12345');
export const HeadAndShouldersIcon = glyph(
  'HeadAndShoulders',
  <>
    <polyline points="2,20 5,10 8,16 12,3 16,16 19,10 22,20" />
    <path
      d="M2 16h20"
      strokeDasharray="2 2"
      opacity=".65"
    />
    <circle
      cx="5"
      cy="10"
      r="1"
    />
    <circle
      cx="12"
      cy="3"
      r="1"
    />
    <circle
      cx="19"
      cy="10"
      r="1"
    />
  </>,
);
export const ElliottCorrectionIcon = waveGlyph('ElliottCorrection', 'ABC');
export const ElliottTriangleIcon = waveGlyph('ElliottTriangle', 'ABCDE');
export const ElliottDoubleComboIcon = waveGlyph('ElliottDoubleCombo', 'WXY');
export const ElliottTripleComboIcon = waveGlyph('ElliottTripleCombo', 'WXYXZ');

export const NoteIcon = glyph(
  'Note',
  <>
    <rect
      x="4"
      y="3"
      width="16"
      height="14"
      rx="1"
    />
    <path d="M8 7h8M8 10h6M12 17v4" />
  </>,
);

export const PriceNoteIcon = glyph(
  'PriceNote',
  <>
    <rect
      x="4"
      y="3"
      width="16"
      height="14"
      rx="1"
    />
    <path d="M12 6v8M14.5 8.5c-.5-.8-3.5-.8-3.5.5s3.5.8 3.5 2.2-3 1.4-3.5.5M12 17v4" />
  </>,
);
export const CurrentBarExtendIcon = glyph(
  'CurrentBarExtend',
  <>
    <path d="M6 3v4m0 10v4" />
    <rect
      x="3"
      y="7"
      width="6"
      height="10"
      rx="1"
    />
    <path
      d="M11 12h9"
      strokeDasharray="2 2.5"
    />
    <path d="m17 9 3 3-3 3M22 5v14" />
  </>,
);
export const IndicatorIcon = glyph(
  'Indicators',
  <>
    <path d="M14 4c-3-2-5 0-5.5 3L6 20c-.4 2-2 2-3 1M5 10h8m2 4 6 7m0-7-6 7" />
  </>,
);
export const TrendLineIcon = glyph(
  'TrendLine',
  <>
    <path d="m5.5 18.5 13-13" />
    <circle
      cx="4"
      cy="20"
      r="2"
    />
    <circle
      cx="20"
      cy="4"
      r="2"
    />
  </>,
);
export const RayIcon = glyph(
  'Ray',
  <>
    <path d="M5.5 18.5 22 2" />
    <circle
      cx="4"
      cy="20"
      r="2"
    />
  </>,
);
export const ExtendedLineIcon = glyph(
  'ExtendedLine',
  <>
    <path d="m2 22 4.75-4.75m2.5-2.5 5.5-5.5m2.5-2.5L22 2" />
    <circle
      cx="8"
      cy="16"
      r="1.75"
    />
    <circle
      cx="16"
      cy="8"
      r="1.75"
    />
  </>,
);
export const HorizontalLineIcon = glyph(
  'HorizontalLine',
  <>
    <path d="M2 12h7m6 0h7" />
    <circle
      cx="12"
      cy="12"
      r="2"
    />
  </>,
);
export const VerticalLineIcon = glyph(
  'VerticalLine',
  <>
    <path d="M12 2v7m0 6v7" />
    <circle
      cx="12"
      cy="12"
      r="2"
    />
  </>,
);
export const ParallelChannelIcon = glyph(
  'ParallelChannel',
  <>
    <path d="m3 15 12-12M9 21 21 9" />
    <path
      d="m5 19 14-14"
      strokeDasharray="2 3"
    />
  </>,
);
export const FibRetracementIcon = glyph(
  'FibRetracement',
  <>
    <path d="M3 4h18M3 10h14M3 15h11M3 20h18" />
    <path
      d="M4 20 20 4"
      strokeDasharray="2 3"
      opacity=".5"
    />
  </>,
);
export const FibExtensionIcon = glyph(
  'FibExtension',
  <>
    <path d="M3 3h18M3 8h18M10 13h11" />
    <path
      d="m3 21 7-8 4 5 7-15"
      strokeDasharray="2 2"
    />
  </>,
);
export const LongPositionIcon = glyph(
  'LongPosition',
  <>
    <path d="M8 3h13v18H8zM8 14h13" />
    <path
      d="M8 3h13v11H8z"
      fill="currentColor"
      opacity=".12"
      stroke="none"
    />
    <path d="M4 20V5m-2 2 2-2 2 2M6 14h17" />
  </>,
);
export const ShortPositionIcon = glyph(
  'ShortPosition',
  <>
    <path d="M8 3h13v18H8zM8 10h13" />
    <path
      d="M8 10h13v11H8z"
      fill="currentColor"
      opacity=".12"
      stroke="none"
    />
    <path d="M4 4v15m-2-2 2 2 2-2M6 10h17" />
  </>,
);
