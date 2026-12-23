import { Button } from '../../../../../../shared/ui/index.ts';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';
import { TIMEFRAMES } from '../../constants.ts';
import { toolbarTimeframes } from '../../toolbar-timeframes/model.ts';
import { useUpdateChartPreferences } from '../context.ts';
import './timeframes-tab.css';

const groups = [
  { label: 'Seconds', suffix: 's' },
  { label: 'Minutes', suffix: 'm' },
  { label: 'Hours', suffix: 'h' },
  { label: 'Days and weeks', suffix: '' },
];

export function TimeframesTab({ value }: { value: string }) {
  const text = useTerminalText();
  const update = useUpdateChartPreferences();
  const selected = toolbarTimeframes(value);

  return (
    <div className="timeframe-settings">
      <p className="timeframe-settings__hint">
        {text(
          'Choose the intervals shown in this workspace. The active interval always remains accessible.',
        )}
      </p>
      {groups.map((group) => (
        <section
          key={group.label}
          className="timeframe-settings__group"
        >
          <h3>{text(group.label)}</h3>
          <div className="timeframe-settings__options">
            {TIMEFRAMES.filter((timeframe) =>
              group.suffix ? timeframe.endsWith(group.suffix) : /[dw]$/.test(timeframe),
            ).map((timeframe) => {
              const checked = selected.includes(timeframe);

              return (
                <Button
                  key={timeframe}
                  variant="tertiary"
                  aria-pressed={checked}
                  aria-label={`${text('Toolbar interval')} ${timeframe}`}
                  isDisabled={checked && selected.length === 1}
                  className="timeframe-settings__option"
                  onPress={() =>
                    update({
                      toolbarTimeframes: JSON.stringify(
                        TIMEFRAMES.filter((item) =>
                          item === timeframe ? !checked : selected.includes(item),
                        ),
                      ),
                    })
                  }
                >
                  <span>{timeframe}</span>
                </Button>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
