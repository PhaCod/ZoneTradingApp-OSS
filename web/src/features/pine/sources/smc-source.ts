import { FUSION_FIELDS } from '../../terminal/lib/smc-fusion/settings.ts';
import type { JsonObject } from '../../../shared/types/json.ts';

/** Pine presentation + the exact trusted 17-model library, not a reduced reimplementation. */
export function smcPineSource(inputs: JsonObject, presentation: string): string {
  const settings = inputs.settings;
  const saved =
    settings && typeof settings === 'object' && !Array.isArray(settings)
      ? (settings.values ?? settings)
      : null;
  const values = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  const fields = FUSION_FIELDS.map((field) => {
    const value = values[field.key] ?? field.default;
    const literal = field.type === 'color' ? String(value) : JSON.stringify(value);
    const options = field.options ? `, options=${JSON.stringify(field.options)}` : '';
    const min = field.min !== undefined ? `, minval=${field.min}` : '';
    const max = field.max !== undefined ? `, maxval=${field.max}` : '';
    const type =
      field.type === 'bool'
        ? 'bool'
        : field.type === 'color'
          ? 'color'
          : field.type === 'int'
            ? 'int'
            : field.type === 'float'
              ? 'float'
              : 'string';

    return `${field.key} = input.${type}(${literal}, ${JSON.stringify(field.label)}, group=${JSON.stringify(field.group)}${options}${min}${max})`;
  });

  return `//@version=6
// ZoneTrading SMC Fusion: all 17 models use the trusted native library.
// zonetrading.smc() is a ZoneTrading extension, not a TradingView built-in.
// Engine logic: features/terminal/lib/smc-fusion/engine.ts; no account orders.
// SourceTF is evaluated by request.security. Drawing code below is editable Pine.
indicator("SMC Fusion", overlay=true, max_boxes_count=500, max_lines_count=500, max_labels_count=500, max_polylines_count=10)
${fields.join('\n')}

f_engine() =>
    zonetrading.smc(${FUSION_FIELDS.map((field) => field.key).join(', ')})
${presentation}`;
}
