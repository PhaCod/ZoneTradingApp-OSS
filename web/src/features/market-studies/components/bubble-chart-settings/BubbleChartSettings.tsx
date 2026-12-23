import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { IndicatorField } from '../../../indicators/components/indicator-field/IndicatorField.tsx';
import { toggle } from '../../definitions/inputs.ts';
import { bubbleChartInputs, parseBubbleSettings } from '../bubble-chart/settings.ts';

export function BubbleChartSettings({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  const inputs = parseBubbleSettings(value);

  return (
    <section className="border-t border-border pt-4">
      <div>
        <h3 className="text-sm font-semibold">{t('studyBubbleChart')}</h3>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          {t('studyBubbleDescription')}
        </p>
      </div>
      {[
        toggle('showVolume', 'studyShowVolume', false),
        toggle('showToast', 'studyBubbleToast', false),
        ...bubbleChartInputs.filter((input) => input.key !== 'showVolume'),
      ].map((input) => (
        <IndicatorField
          key={input.key}
          input={input}
          value={inputs[input.key] ?? input.defaultValue}
          onChange={(next) => onChange(JSON.stringify({ ...inputs, [input.key]: next }))}
        />
      ))}
      {inputs.showToast === true && (
        <>
          <p className="pt-2 text-xs leading-relaxed text-muted-foreground">
            {t('studyBubbleToastHint')}
          </p>
        </>
      )}
    </section>
  );
}
