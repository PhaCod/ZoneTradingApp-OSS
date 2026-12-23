import { useState, type KeyboardEvent } from 'react';
import { ControlButton } from '../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { IndicatorSettingsFrame } from '../indicator-settings-frame/IndicatorSettingsFrame.tsx';
import { IndicatorField } from '../indicator-field/IndicatorField.tsx';
import './indicator-settings.css';
import { ScrollArea } from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { indicatorDefinition } from '../../registry/index.ts';
import type { IndicatorInstance } from '../../registry/types.ts';
import { IndicatorVisibility } from '../indicator-visibility/IndicatorVisibility.tsx';
import { instanceVisibility, withInstanceVisibility } from '../../visibility.ts';

export function IndicatorSettings({
  instance,
  onChange,
  onClose,
  timeframe,
}: {
  instance: IndicatorInstance;
  onChange: (instance: IndicatorInstance) => void;
  onClose: () => void;
  timeframe?: string;
}) {
  const { t } = useI18n();
  const definition = indicatorDefinition(instance.definitionId);
  const [selected, setSelected] = useState('');
  if (!definition) {
    return null;
  }

  const groups = [
    ...new Set(definition.inputs.map((input) => input.group ?? 'indicatorParameters')),
  ];
  if (definition.styleControls !== false) {
    groups.push('appearance');
  }
  groups.push('indicatorVisibility');
  const definitionName = definition.nameKey ? t(definition.nameKey) : definition.name;
  const active = groups.includes(selected as (typeof groups)[number])
    ? selected
    : groups[0];
  const moveTab = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const { key } = event;
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) {
      return;
    }
    event.preventDefault();
    const direction = key === 'ArrowRight' ? 1 : -1;
    const next =
      key === 'Home'
        ? 0
        : key === 'End'
          ? groups.length - 1
          : (index + direction + groups.length) % groups.length;
    setSelected(groups[next]!);
    const tabs =
      event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
        '[role="tab"]',
      );
    tabs?.[next]?.focus();
  };

  return (
    <IndicatorSettingsFrame
      className="indicator-settings-frame--compact"
      title={definitionName}
      closeLabel={t('close')}
      onClose={onClose}
      resetLabel={t('reset')}
      description={definition.descriptionKey ? t(definition.descriptionKey) : undefined}
      onReset={() =>
        onChange(
          active === 'indicatorVisibility'
            ? withInstanceVisibility(instance, { visible: true, timeframes: [] })
            : {
                ...instance,
                inputs: Object.fromEntries(
                  definition.inputs.map((input) => [
                    input.key,
                    structuredClone(input.defaultValue),
                  ]),
                ),
                style: {},
              },
        )
      }
    >
      <div
        role="tablist"
        aria-label={t('indicatorParameters')}
        className="indicator-settings__tabs"
      >
        {groups.map((group) => (
          <ControlButton
            key={group}
            role="tab"
            tabIndex={active === group ? 0 : -1}
            aria-selected={active === group}
            onClick={() => setSelected(group)}
            onKeyDown={(event) => moveTab(event, groups.indexOf(group))}
            className="indicator-settings__tab"
          >
            {t(group)}
          </ControlButton>
        ))}
      </div>
      {active === 'indicatorVisibility' ? (
        <ScrollArea
          label={t('indicatorVisibility')}
          className="indicator-settings__body"
        >
          <div role="tabpanel">
            <IndicatorVisibility
              {...instanceVisibility(instance)}
              currentTimeframe={timeframe}
              onChange={(visibility) =>
                onChange(withInstanceVisibility(instance, visibility))
              }
            />
          </div>
        </ScrollArea>
      ) : (
        <ScrollArea
          label={definitionName}
          className="indicator-settings__body"
        >
          <div
            role="tabpanel"
            className="indicator-settings__fields"
          >
            {definition.inputs
              .filter((input) => (input.group ?? 'indicatorParameters') === active)
              .map((input) => (
                <IndicatorField
                  key={input.key}
                  input={input}
                  value={instance.inputs[input.key] ?? input.defaultValue}
                  onChange={(value) =>
                    onChange({
                      ...instance,
                      inputs: {
                        ...instance.inputs,
                        [input.key]: value,
                        ...(input.key === 'position' ? { floatingPosition: null } : {}),
                      },
                    })
                  }
                />
              ))}
            {active === 'appearance' && (
              <div className="indicator-settings__style">
                <IndicatorField
                  input={{
                    key: 'color',
                    label: '',
                    labelKey: 'selectedColor',
                    kind: 'color',
                    defaultValue: '#006fee',
                  }}
                  value={instance.style.color ?? '#006fee'}
                  onChange={(color) =>
                    onChange({ ...instance, style: { ...instance.style, color } })
                  }
                />
                <IndicatorField
                  input={{
                    key: 'lineWidth',
                    label: '',
                    labelKey: 'lineWidth',
                    kind: 'number',
                    defaultValue: 1,
                    min: 1,
                    max: 4,
                  }}
                  value={instance.style.lineWidth ?? 1}
                  onChange={(lineWidth) =>
                    onChange({ ...instance, style: { ...instance.style, lineWidth } })
                  }
                />
              </div>
            )}
          </div>
        </ScrollArea>
      )}
    </IndicatorSettingsFrame>
  );
}
