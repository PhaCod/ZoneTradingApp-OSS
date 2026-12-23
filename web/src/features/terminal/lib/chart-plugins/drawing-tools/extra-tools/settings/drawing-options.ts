import type { DrawingLine } from '../../../../../pages/trading/constants.ts';
import {
  isToolColor,
  type AnyToolOptions,
  type ToolOptionsDefinition,
} from '../options.ts';

/**
 * Generic wrappers that keep a tool's options truthful for drawings whose
 * strokes historically followed the drawing's own fields (colour, width,
 * pattern). Geometry and the settings dialog both read through the wrapped
 * definition, so the dialog always shows what is rendered.
 */

type Holder = Pick<DrawingLine, 'toolOptions'>;
type Fields = Partial<DrawingLine>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const storedOptions = (drawing: Holder) =>
  isRecord(drawing.toolOptions) ? drawing.toolOptions : {};

/**
 * Per-key fallbacks: a key the drawing does not store reads `fallback(drawing)`
 * (when it provides that key) instead of the schema default. Patches still
 * store only the edited keys, so unstored values keep following the drawing.
 */
export function withDrawingFallbacks<V extends Record<string, unknown>>(
  definition: ToolOptionsDefinition<V>,
  fallback: (drawing: Fields) => Partial<V>,
): ToolOptionsDefinition<V> {
  return {
    ...definition,
    read(drawing) {
      const values = definition.read(drawing);
      const stored = storedOptions(drawing);
      const legacy = fallback(drawing as Fields);
      for (const key of Object.keys(legacy) as (keyof V & string)[]) {
        if (!Object.hasOwn(stored, key) && legacy[key] !== undefined) {
          values[key] = structuredClone(legacy[key]) as V[typeof key];
        }
      }

      return values;
    },
  };
}

export interface DrawingColorBinding<K extends string> {
  key: K;
  /**
   * 'always': the option's colour is the drawing colour (the quick toolbar and
   * the generic line row recolour it; editing it writes `drawing.color`).
   * 'unchecked': a "custom colour" toggle-line reads the drawing colour while
   * its checkbox is off, so the swatch shows the colour actually used.
   */
  mode?: 'always' | 'unchecked';
}

/**
 * Binds colour-bearing options (line, toggle-line, color) to `drawing.color`.
 * Extra members of the wrapped definition (e.g. `isLegacy`) are kept.
 */
export function bindDrawingColor<D extends AnyToolOptions>(
  definition: D,
  bindings: readonly DrawingColorBinding<keyof ReturnType<D['read']> & string>[],
): D {
  return {
    ...definition,
    read(drawing: Holder) {
      const values = definition.read(drawing);
      const color = (drawing as Fields).color;
      if (!isToolColor(color)) {
        return values;
      }
      for (const { key, mode = 'always' } of bindings) {
        const value = values[key];
        if (isRecord(value) && (mode === 'always' || value.enabled === false)) {
          values[key] = { ...value, color: color.trim() };
        }
      }

      return values;
    },
    patch(drawing: Holder, patchValues: Record<string, unknown>) {
      const next = definition.patch(drawing, patchValues);
      for (const { key, mode = 'always' } of bindings) {
        const value = patchValues[key];
        if (mode === 'always' && isRecord(value) && isToolColor(value.color)) {
          // The dialog spreads this patch over the drawing.
          return Object.assign(next, { color: value.color.trim() });
        }
      }

      return next;
    },
  } as D;
}
