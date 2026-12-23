import {
  isFreehandPath,
  pathPattern,
} from '../../../../lib/chart-plugins/drawing-tools/pathPatterns.ts';
import type { DrawingLine } from '../../constants.ts';
import { NumRow } from '../num-row/NumRow.tsx';

export function CoordinateInputs({
  drawing,
  patch,
}: {
  drawing: DrawingLine;
  patch: (p: Partial<DrawingLine>) => void;
}) {
  const isPos = drawing.type === 'position';
  if (isFreehandPath(drawing)) {
    // Freehand strokes have hundreds of samples; move them by dragging.
    return null;
  }
  if (drawing.type === 'path' && drawing.pathPoints) {
    const points = drawing.pathPoints;
    const pattern = pathPattern(drawing);
    const labels = drawing.pathPattern ? pattern?.coordinates : pattern?.labels;
    const edit = (index: number, field: 'time' | 'price', value: number) => {
      const pathPoints = points.map((point, at) =>
        at === index ? { ...point, [field]: value } : point,
      );
      const first = pathPoints[0]!;
      const last = pathPoints[pathPoints.length - 1]!;
      patch({
        pathPoints,
        time: first.time,
        price: first.price,
        time2: last.time,
        price2: last.price,
      });
    };

    return (
      <>
        {points.map((point, index) => (
          <div
            key={index}
            className="space-y-2 border-b border-border pb-2"
          >
            <NumRow
              label={(labels?.[index] ?? 'Point ' + (index + 1)) + ' price'}
              value={point.price}
              onChange={(value) => edit(index, 'price', value)}
            />
            <NumRow
              label={(labels?.[index] ?? 'Point ' + (index + 1)) + ' time'}
              value={point.time}
              onChange={(value) => edit(index, 'time', value)}
            />
          </div>
        ))}
      </>
    );
  }

  return (
    <>
      <NumRow
        label={isPos ? 'Entry' : 'Price'}
        value={drawing.price}
        onChange={(price) => patch({ price })}
      />
      {drawing.price2 != null && !isPos && (
        <NumRow
          label="Price 2"
          value={drawing.price2}
          onChange={(price2) => patch({ price2 })}
        />
      )}
      {isPos && (
        <NumRow
          label="Stop"
          value={drawing.stopPrice}
          onChange={(stopPrice) => patch({ stopPrice })}
        />
      )}
      {isPos && (
        <NumRow
          label="Target"
          value={drawing.targetPrice}
          onChange={(targetPrice) => patch({ targetPrice })}
        />
      )}
      {isPos && (
        <NumRow
          label="Risk %"
          value={drawing.riskPct ?? 1}
          onChange={(riskPct) => patch({ riskPct })}
        />
      )}
    </>
  );
}
