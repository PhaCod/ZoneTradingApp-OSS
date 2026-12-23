import type { ReactNode } from 'react';

import './guide-mascot.css';

export type GuideMascotMood =
  | 'wave'
  | 'point'
  | 'focused'
  | 'thinking'
  | 'excited'
  | 'wink'
  | 'proud'
  | 'curious'
  | 'celebrate';

const BODY = '#22c55e';
const SHADE = '#15803d';
const INK = '#0f2a1a';
const CHEEK = '#fb7185';

/** Eye pair for a mood (left eye at x=32, right at x=48, y=36). */
function eyes(mood: GuideMascotMood): ReactNode {
  const open = (x: number, r = 3.4) => (
    <g key={x}>
      <circle
        cx={x}
        cy={36}
        r={r}
        fill={INK}
      />
      <circle
        cx={x + 1.1}
        cy={34.8}
        r={1.1}
        fill="#fff"
      />
    </g>
  );
  const arc = (x: number) => (
    <path
      key={x}
      d={`M${x - 3.5} 37 Q${x} 32 ${x + 3.5} 37`}
      stroke={INK}
      strokeWidth={2.2}
      strokeLinecap="round"
      fill="none"
    />
  );
  const star = (x: number) => (
    <path
      key={x}
      d={`M${x} 31.5 L${x + 1.3} 34.7 L${x + 4.5} 36 L${x + 1.3} 37.3 L${x} 40.5 L${x - 1.3} 37.3 L${x - 4.5} 36 L${x - 1.3} 34.7 Z`}
      fill={INK}
    />
  );
  const lid = (x: number) => (
    <g key={x}>
      <circle
        cx={x}
        cy={37}
        r={3}
        fill={INK}
      />
      <path
        d={`M${x - 4} 34.5 L${x + 4} 34.5`}
        stroke={BODY}
        strokeWidth={3}
      />
      <path
        d={`M${x - 4} 34 L${x + 4} 35`}
        stroke={INK}
        strokeWidth={1.6}
        strokeLinecap="round"
      />
    </g>
  );

  switch (mood) {
    case 'wave':
    case 'proud':
      return [arc(32), arc(48)];
    case 'excited':
    case 'celebrate':
      return [star(32), star(48)];
    case 'wink':
      return [open(32), arc(48)];
    case 'focused':
      return [lid(32), lid(48)];
    case 'curious':
      return [open(32, 4.2), open(48, 4.2)];
    case 'thinking':
      // Looking up and aside while it thinks.
      return [
        <g
          key="l"
          transform="translate(1.5 -2)"
        >
          {open(31)}
        </g>,
        <g
          key="r"
          transform="translate(1.5 -2)"
        >
          {open(47)}
        </g>,
      ];
    default:
      return [open(32), open(48)];
  }
}

function mouth(mood: GuideMascotMood): ReactNode {
  const stroke = { stroke: INK, strokeWidth: 2.2, strokeLinecap: 'round' as const };
  switch (mood) {
    case 'excited':
    case 'celebrate':
      return (
        <path
          d="M33 44 Q40 54 47 44 Z"
          fill={INK}
        />
      );
    case 'curious':
      return (
        <ellipse
          cx={40}
          cy={47}
          rx={2.6}
          ry={3.2}
          fill={INK}
        />
      );
    case 'thinking':
      return (
        <path
          d="M36 46 Q41 49 45 45.5"
          fill="none"
          {...stroke}
        />
      );
    case 'focused':
      return (
        <path
          d="M35 46.5 L45 46.5"
          fill="none"
          {...stroke}
        />
      );
    default:
      return (
        <path
          d="M34 45 Q40 51 46 45"
          fill="none"
          {...stroke}
        />
      );
  }
}

/** Little arms: raised, pointing or resting by the body. */
function arms(mood: GuideMascotMood): ReactNode {
  const arm = { stroke: SHADE, strokeWidth: 4, strokeLinecap: 'round' as const };
  const left =
    mood === 'excited' || mood === 'celebrate' ? (
      <path
        d="M21 40 Q13 33 12 24"
        fill="none"
        {...arm}
      />
    ) : (
      <path
        d="M21 44 Q14 48 13 54"
        fill="none"
        {...arm}
      />
    );
  let right: ReactNode = (
    <path
      d="M59 44 Q66 48 67 54"
      fill="none"
      {...arm}
    />
  );
  if (mood === 'wave') {
    right = (
      <path
        className="guide-mascot__wave"
        d="M59 40 Q67 33 68 24"
        fill="none"
        {...arm}
      />
    );
  } else if (mood === 'point' || mood === 'focused') {
    right = (
      <path
        d="M59 42 L71 38"
        fill="none"
        {...arm}
      />
    );
  } else if (mood === 'excited' || mood === 'celebrate') {
    right = (
      <path
        d="M59 40 Q67 33 68 24"
        fill="none"
        {...arm}
      />
    );
  } else if (mood === 'thinking') {
    right = (
      <path
        d="M59 46 Q60 52 50 50"
        fill="none"
        {...arm}
      />
    );
  }

  return (
    <>
      {left}
      {right}
    </>
  );
}

function extras(mood: GuideMascotMood): ReactNode {
  if (mood === 'thinking') {
    return (
      <text
        x={64}
        y={18}
        className="guide-mascot__mark"
      >
        ?
      </text>
    );
  }
  if (mood === 'curious') {
    return (
      <text
        x={63}
        y={18}
        className="guide-mascot__mark"
      >
        !
      </text>
    );
  }
  if (mood === 'celebrate') {
    return (
      <g className="guide-mascot__confetti">
        <rect
          x={8}
          y={10}
          width={4}
          height={4}
          fill="#facc15"
          transform="rotate(20 10 12)"
        />
        <rect
          x={66}
          y={8}
          width={4}
          height={4}
          fill="#60a5fa"
          transform="rotate(-15 68 10)"
        />
        <circle
          cx={72}
          cy={30}
          r={2}
          fill={CHEEK}
        />
        <circle
          cx={6}
          cy={30}
          r={2}
          fill="#a78bfa"
        />
      </g>
    );
  }
  if (mood === 'proud') {
    return (
      <path
        d="M64 12 L65.4 15.6 L69 17 L65.4 18.4 L64 22 L62.6 18.4 L59 17 L62.6 15.6 Z"
        fill="#facc15"
      />
    );
  }

  return null;
}

/**
 * Zoni, the guides' own mascot: a small bullish candle with a wick, drawn here
 * (no third-party character or artwork). Its mood follows the guide step.
 */
export function GuideMascot({
  mood,
  size = 84,
}: {
  mood: GuideMascotMood;
  size?: number;
}) {
  return (
    <svg
      className="guide-mascot"
      data-mood={mood}
      width={size}
      height={size}
      viewBox="0 0 80 80"
      aria-hidden="true"
    >
      <g className="guide-mascot__figure">
        <path
          d="M40 4 L40 16 M40 64 L40 76"
          stroke={SHADE}
          strokeWidth={3}
          strokeLinecap="round"
        />
        {arms(mood)}
        <rect
          x={20}
          y={16}
          width={40}
          height={48}
          rx={13}
          fill={BODY}
          stroke={SHADE}
          strokeWidth={2}
        />
        <rect
          x={25}
          y={20}
          width={8}
          height={14}
          rx={4}
          fill="#fff"
          opacity={0.28}
        />
        {eyes(mood)}
        <ellipse
          cx={27}
          cy={43}
          rx={3.2}
          ry={2}
          fill={CHEEK}
          opacity={0.55}
        />
        <ellipse
          cx={53}
          cy={43}
          rx={3.2}
          ry={2}
          fill={CHEEK}
          opacity={0.55}
        />
        {mouth(mood)}
      </g>
      {extras(mood)}
    </svg>
  );
}
