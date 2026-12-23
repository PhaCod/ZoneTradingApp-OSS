import type { DrawingLine } from '../chart/drawing-engine/contracts.ts';
import { drawingTools } from '../chart/drawing-engine/catalog.ts';
import { isJsonObject } from '../../shared/types/json.ts';

const supported = new Set<string>(drawingTools.map((tool) => tool.value));

export function importDrawings(value: unknown): DrawingLine[] {
  if (!Array.isArray(value) || value.length > 20000) {
    return [];
  }

  return value.filter(
    (drawing): drawing is DrawingLine =>
      isJsonObject(drawing) &&
      typeof drawing.id === 'string' &&
      typeof drawing.type === 'string' &&
      supported.has(drawing.type) &&
      typeof drawing.color === 'string' &&
      typeof drawing.price === 'number' &&
      Number.isFinite(drawing.price),
  );
}
