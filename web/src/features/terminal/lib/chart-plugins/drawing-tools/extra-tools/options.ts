import type {
  DrawingLine,
  DrawingLineStyle,
} from '../../../../pages/trading/constants.ts';

/**
 * Per-tool options for geometry drawing tools. A tool declares its options once
 * with `defineToolOptions`; that single declaration yields both the typed
 * accessor its geometry reads and the control schema the settings dialog
 * renders. Values live in `DrawingLine.toolOptions` (plain JSON): reading
 * merges validated stored values over defaults, invalid values fall back to
 * their defaults, and keys the declaration does not know are preserved.
 */

export const LINE_STYLES: readonly DrawingLineStyle[] = [
  'solid',
  'dashed',
  'dotted',
  'dash-dot',
];

export interface ColorValue {
  color: string;
  /** 0–1. */
  opacity: number;
}

export interface LineValue {
  color: string;
  width: number;
  style: DrawingLineStyle;
}

/** TradingView-style "☑ colour (line style)" row. */
export interface ToggleLineValue extends LineValue {
  enabled: boolean;
}

export interface ToolLevel {
  value: number;
  color: string;
  enabled: boolean;
}

type OptionValues = Readonly<Record<string, unknown>>;

interface OptionBase<K extends string = string> {
  key: K;
  /** English label; translated through the terminal dictionaries. */
  label: string;
  hint?: string;
  /** Hide the control (not the value) unless this returns true. */
  visibleWhen?: (values: OptionValues) => boolean;
}

export interface ToggleOption<K extends string = string> extends OptionBase<K> {
  kind: 'toggle';
  default: boolean;
}

export interface NumberOption<K extends string = string> extends OptionBase<K> {
  kind: 'number';
  default: number;
  min: number;
  max: number;
  step?: number;
  /** Stored values are rounded to whole numbers. */
  integer?: boolean;
}

export interface SelectOption<
  K extends string = string,
  V extends string = string,
> extends OptionBase<K> {
  kind: 'select';
  default: V;
  options: readonly { value: V; label: string }[];
}

export interface ColorOption<K extends string = string> extends OptionBase<K> {
  kind: 'color';
  default: ColorValue;
  /** Show the opacity field (default true). */
  opacity?: boolean;
}

export interface LineOption<K extends string = string> extends OptionBase<K> {
  kind: 'line';
  default: LineValue;
  /** Show the colour swatch (default true). */
  color?: boolean;
}

export interface ToggleLineOption<K extends string = string> extends OptionBase<K> {
  kind: 'toggle-line';
  default: ToggleLineValue;
  /** Also show line width and pattern (default false). */
  lineStyle?: boolean;
}

export interface LevelsOption<K extends string = string> extends OptionBase<K> {
  kind: 'levels';
  default: readonly ToolLevel[];
  /** Maximum number of rows (default 24). */
  maxItems?: number;
  min?: number;
  max?: number;
  step?: number;
}

export interface TextOption<K extends string = string> extends OptionBase<K> {
  kind: 'text';
  default: string;
  multiline?: boolean;
  /** Longer stored text is truncated (default 500). */
  maxLength?: number;
  placeholder?: string;
}

export type ToolOption =
  | ToggleOption
  | NumberOption
  | SelectOption
  | ColorOption
  | LineOption
  | ToggleLineOption
  | LevelsOption
  | TextOption;

export type ToolOptionKind = ToolOption['kind'];

export interface ToolOptionSection {
  /** Section heading (English). */
  title: string;
  /** Dialog tab the section belongs to (default 'style'). */
  tab?: 'style' | 'text';
  options: readonly ToolOption[];
}

export interface ToolOptionsSchema {
  sections: readonly ToolOptionSection[];
}

type OptionValue<O> = O extends { kind: 'toggle' }
  ? boolean
  : O extends { kind: 'number' }
    ? number
    : O extends { kind: 'select'; options: readonly { value: infer V }[] }
      ? V
      : O extends { kind: 'color' }
        ? ColorValue
        : O extends { kind: 'line' }
          ? LineValue
          : O extends { kind: 'toggle-line' }
            ? ToggleLineValue
            : O extends { kind: 'levels' }
              ? ToolLevel[]
              : O extends { kind: 'text' }
                ? string
                : never;

type SchemaOption<S extends ToolOptionsSchema> = S['sections'][number]['options'][number];

/** Typed values for a schema, keyed by each option's `key`. */
export type ToolOptionValues<S extends ToolOptionsSchema> = {
  -readonly [O in SchemaOption<S> as O['key']]: OptionValue<O>;
};

type OptionsHolder = Pick<DrawingLine, 'toolOptions'>;

/**
 * Type-erased definition used by registries and the dialog. Methods (not
 * function properties) keep typed definitions assignable to it.
 */
export interface AnyToolOptions {
  readonly schema: ToolOptionsSchema;
  readonly options: readonly ToolOption[];
  defaults(): Record<string, unknown>;
  read(drawing: OptionsHolder): Record<string, unknown>;
  patch(drawing: OptionsHolder, values: Record<string, unknown>): OptionsHolder;
  reset(drawing: OptionsHolder): OptionsHolder;
}

export interface ToolOptionsDefinition<
  V extends Record<string, unknown>,
> extends AnyToolOptions {
  defaults(): V;
  /** Defaults merged with every valid stored value. */
  read(drawing: OptionsHolder): V;
  /** Drawing patch that writes `values`, keeping every other stored key. */
  patch(drawing: OptionsHolder, values: Partial<V>): OptionsHolder;
  /** Drawing patch that removes this schema's keys, keeping unknown keys. */
  reset(drawing: OptionsHolder): OptionsHolder;
}

// ── Validation ──────────────────────────────────────────────────────────────

const COLOR =
  /^(#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})|rgba?\([\d\s.,%]+\))$/i;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

export const isToolColor = (value: unknown): value is string =>
  typeof value === 'string' && COLOR.test(value.trim());

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));

function numberValue(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  integer = false,
) {
  if (!finite(value)) {
    return fallback;
  }
  const next = clamp(value, min, max);

  return integer ? Math.round(next) : next;
}

const color = (value: unknown, fallback: string) =>
  isToolColor(value) ? value.trim() : fallback;

const lineStyle = (value: unknown, fallback: DrawingLineStyle) =>
  LINE_STYLES.includes(value as DrawingLineStyle)
    ? (value as DrawingLineStyle)
    : fallback;

function lineValue(value: unknown, fallback: LineValue): LineValue {
  const raw = isRecord(value) ? value : {};

  return {
    color: color(raw.color, fallback.color),
    width: numberValue(raw.width, fallback.width, 0.1, 10),
    style: lineStyle(raw.style, fallback.style),
  };
}

/** Validated value for one option; anything invalid becomes its default. */
export function validateToolOption(option: ToolOption, value: unknown): unknown {
  switch (option.kind) {
    case 'toggle':
      return typeof value === 'boolean' ? value : option.default;
    case 'number':
      return numberValue(value, option.default, option.min, option.max, option.integer);
    case 'select':
      return option.options.some((item) => item.value === value) ? value : option.default;
    case 'color': {
      const raw = isRecord(value) ? value : {};

      return {
        color: color(raw.color, option.default.color),
        opacity: numberValue(raw.opacity, option.default.opacity, 0, 1),
      } satisfies ColorValue;
    }
    case 'line':
      return lineValue(value, option.default);
    case 'toggle-line': {
      const raw = isRecord(value) ? value : {};

      return {
        ...lineValue(raw, option.default),
        enabled: typeof raw.enabled === 'boolean' ? raw.enabled : option.default.enabled,
      } satisfies ToggleLineValue;
    }
    case 'levels': {
      if (!Array.isArray(value)) {
        return option.default.map((level) => ({ ...level }));
      }
      const min = option.min ?? -1e6;
      const max = option.max ?? 1e6;

      return value
        .filter((item): item is Record<string, unknown> => isRecord(item))
        .filter((item) => finite(item.value))
        .slice(0, option.maxItems ?? 24)
        .map((item, index): ToolLevel => ({
          value: clamp(item.value as number, min, max),
          color: color(item.color, option.default[index]?.color ?? '#787b86'),
          enabled: typeof item.enabled === 'boolean' ? item.enabled : true,
        }));
    }
    case 'text':
      return typeof value === 'string'
        ? value.slice(0, option.maxLength ?? 500)
        : option.default;
  }
}

/** Deep copy of an option default so callers can never mutate the schema. */
const defaultOf = (option: ToolOption): unknown => structuredClone(option.default);

/**
 * Declare a tool's options once. `const` inference keeps keys and select values
 * literal, so `read()` is fully typed:
 *
 *   export const FRVP_OPTIONS = defineToolOptions({
 *     sections: [{ title: 'Inputs', options: [
 *       { kind: 'number', key: 'rowSize', label: 'Row size', default: 24, min: 1, max: 1000 },
 *     ] }],
 *   });
 *   FRVP_OPTIONS.read(drawing).rowSize; // number
 */
export function defineToolOptions<const S extends ToolOptionsSchema>(
  schema: S,
): ToolOptionsDefinition<ToolOptionValues<S>> {
  type V = ToolOptionValues<S>;
  const options = schema.sections.flatMap((section) => section.options);
  const keys = new Set(options.map((option) => option.key));
  if (keys.size !== options.length) {
    throw new Error('Tool option keys must be unique within a tool.');
  }
  const defaults = () =>
    Object.fromEntries(options.map((option) => [option.key, defaultOf(option)])) as V;

  return {
    schema,
    options,
    defaults,
    read(drawing) {
      const stored = isRecord(drawing.toolOptions) ? drawing.toolOptions : {};

      return Object.fromEntries(
        options.map((option) => [
          option.key,
          Object.hasOwn(stored, option.key)
            ? structuredClone(validateToolOption(option, stored[option.key]))
            : defaultOf(option),
        ]),
      ) as V;
    },
    patch(drawing, values) {
      const stored = isRecord(drawing.toolOptions) ? drawing.toolOptions : {};

      return {
        toolOptions: { ...structuredClone(stored), ...structuredClone(values) },
      };
    },
    reset(drawing) {
      const stored = isRecord(drawing.toolOptions) ? drawing.toolOptions : {};
      const kept = Object.fromEntries(
        Object.entries(stored).filter(([key]) => !keys.has(key)),
      );

      return {
        toolOptions: Object.keys(kept).length ? structuredClone(kept) : undefined,
      };
    },
  };
}

/** Settings registration for one geometry tool (see extra-tools/settings). */
export interface ExtraToolSettings {
  /** Tool-specific options rendered as sections in the Style/Text tabs. */
  options?: AnyToolOptions;
  /**
   * Generic appearance rows kept from the original dialog. Defaults: line
   * colour/width/pattern on; background colour/opacity when the tool fills.
   */
  line?: boolean;
  fill?: boolean;
  /**
   * Colours the tool renders when the drawing leaves `fillColor` / `textColor`
   * unset (when they differ from the generic `drawing.color` fallback), so the
   * generic background and text colour rows show what is drawn.
   */
  effectiveColors?: (
    drawing: DrawingLine,
  ) => Partial<Pick<DrawingLine, 'fillColor' | 'textColor'>>;
}
