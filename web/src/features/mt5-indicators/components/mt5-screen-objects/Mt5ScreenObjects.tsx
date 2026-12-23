import { createPortal } from 'react-dom';
import type { CSSProperties } from 'react';

import type { BridgeObject } from '../../model/api.ts';
import { OBJ, objectColor } from '../../model/objects.ts';
import './mt5-screen-objects.css';

/** x/y factors of ENUM_ANCHOR_POINT (0 left-upper … 8 center) for OBJ_LABEL. */
const ANCHORS: readonly [number, number][] = [
  [0, 0],
  [0, 0.5],
  [0, 1],
  [0.5, 1],
  [1, 1],
  [1, 0.5],
  [1, 0],
  [0.5, 0],
  [0.5, 0.5],
];

function placement(object: BridgeObject): CSSProperties {
  const corner = object.co ?? 0;
  const right = corner === 2 || corner === 3;
  const bottom = corner === 1 || corner === 2;
  const x = object.x ?? 0;
  const y = object.y ?? 0;
  const style: CSSProperties = {
    [right ? 'right' : 'left']: x,
    [bottom ? 'bottom' : 'top']: y,
  };
  if (object.t === OBJ.LABEL) {
    // A label's anchor point sits at the distance; the others use their own
    // upper-left corner, measured from the chosen chart corner.
    const [ax, ay] = ANCHORS[object.an ?? 0] ?? [0, 0];
    style.transform = `translate(${right ? (1 - ax) * 100 : -ax * 100}%, ${bottom ? (1 - ay) * 100 : -ay * 100}%)`;
  } else {
    style.transform = `translate(${right ? 100 : 0}%, ${bottom ? 100 : 0}%)`;
    style.width = object.xs ?? 0;
    style.height = object.ys ?? 0;
  }

  return style;
}

/**
 * Chart objects placed in pixels from a corner (labels, rectangle labels,
 * buttons, edits) and the indicator's Comment(), over the price chart. They are
 * shown, not interactive: clicks pass through to the chart.
 */
export function Mt5ScreenObjects({
  host,
  objects,
  comment,
  insets,
  title,
  textScale = 1,
}: {
  host: HTMLElement;
  objects: readonly BridgeObject[];
  comment: string;
  insets: { right: number; bottom: number };
  title: string;
  textScale?: number;
}) {
  const sorted = [...objects].sort((a, b) => (a.z ?? 0) - (b.z ?? 0));
  if (!sorted.length && !comment) {
    return null;
  }

  return createPortal(
    <div
      className="mt5-screen-objects"
      aria-label={title}
      data-testid="mt5-screen-objects"
      style={{ right: insets.right, bottom: insets.bottom }}
    >
      {comment && (
        <pre
          className="mt5-screen-objects__comment"
          style={textScale === 1 ? undefined : { fontSize: `${textScale}em` }}
        >
          {comment}
        </pre>
      )}
      {sorted.map((object) => {
        const text = object.tx ?? '';
        const color = objectColor(object.c) ?? undefined;
        const font = {
          fontFamily: object.fn ? `"${object.fn}", var(--font-sans)` : undefined,
          fontSize: Math.max(6, Math.round((object.fs || 9) * 1.33 * textScale)),
        };
        if (object.t === OBJ.LABEL) {
          return (
            <span
              key={object.n}
              className="mt5-screen-objects__label"
              style={{ ...placement(object), ...font, color }}
            >
              {text}
            </span>
          );
        }
        if (object.t === OBJ.BITMAP_LABEL) {
          return null; // images live in the indicator's resources
        }
        const background = objectColor(object.bg) ?? 'transparent';
        const border =
          object.t === OBJ.RECTANGLE_LABEL
            ? objectColor(object.c)
            : objectColor(object.bc);

        return (
          <div
            key={object.n}
            className="mt5-screen-objects__box"
            style={{
              ...placement(object),
              ...font,
              background,
              borderColor: border ?? 'transparent',
              color: object.t === OBJ.RECTANGLE_LABEL ? undefined : color,
            }}
          >
            {object.t !== OBJ.RECTANGLE_LABEL && text}
          </div>
        );
      })}
    </div>,
    host,
  );
}
