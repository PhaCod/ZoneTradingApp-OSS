import { useI18n } from '../../../../../shared/i18n/useI18n.ts';
import type { JsonObject } from '../../../../../shared/types/json.ts';
import { IndicatorField } from '../../../../indicators/components/indicator-field/IndicatorField.tsx';
import {
  DEFAULT_FOOTPRINT_SETTINGS,
  footprintChartInputs,
  readFootprintSettings,
} from '../../../lib/footprint/settings.ts';
import { useLiquidityStatuses } from '../footprintState.ts';

const LIQUIDITY_LAYERS = new Set(['liquidityOpacity', 'liquidityScale']);
const VOLUME_LAYERS = new Set(['heatmapOpacity', 'heatmapScale']);

/** Additive Footprint chart options; a saved 'delta-volume' mode reads as Auto. */
export function FootprintChartSettings({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  const inputs = readFootprintSettings(value) as JsonObject;
  const liquidity = inputs.liquidity ?? DEFAULT_FOOTPRINT_SETTINGS.liquidity;
  const volume = inputs.heatmap ?? DEFAULT_FOOTPRINT_SETTINGS.heatmap;
  const statuses = useLiquidityStatuses();
  const unavailable = [
    ...new Set(
      statuses.filter((status) => status.available === false).map((s) => s.symbol),
    ),
  ];
  const retention = statuses[0]?.retentionDays ?? 7;

  return (
    <section
      className="border-t border-border pt-4"
      aria-label={t('studyFootprintChart')}
    >
      <div>
        <h3 className="text-sm font-semibold">{t('studyFootprintChart')}</h3>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          {t('studyFootprintDescription')}
        </p>
      </div>
      {footprintChartInputs
        .filter(
          (input) =>
            !(LIQUIDITY_LAYERS.has(input.key) && !liquidity) &&
            !(VOLUME_LAYERS.has(input.key) && !volume),
        )
        .map((input) => (
          <IndicatorField
            key={input.key}
            input={input}
            value={inputs[input.key] ?? input.defaultValue}
            onChange={(next) =>
              onChange(JSON.stringify({ ...inputs, [input.key]: next }))
            }
          />
        ))}
      {liquidity !== false && (
        <p className="pt-2 text-xs leading-relaxed text-muted-foreground">
          {t('studyFootprintLiquidityInfo').replace(
            '{days}',
            String(Number(retention.toFixed(2))),
          )}
        </p>
      )}
      {liquidity !== false &&
        unavailable.map((symbol) => (
          <p
            key={symbol}
            role="note"
            className="pt-1 text-xs leading-relaxed text-warning"
          >
            {t('studyFootprintNoDepth').replace('{symbol}', symbol)}
          </p>
        ))}
    </section>
  );
}
