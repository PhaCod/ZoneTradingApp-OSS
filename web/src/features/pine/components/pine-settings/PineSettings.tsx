import { useState } from 'react';
import { Code2 } from 'lucide-react';
import type { IndicatorInstance } from '../../../indicators/registry/types.ts';
import { IndicatorSettingsFrame } from '../../../indicators/components/indicator-settings-frame/IndicatorSettingsFrame.tsx';
import { IndicatorField } from '../../../indicators/components/indicator-field/IndicatorField.tsx';
import { Button, ScrollArea, Select } from '../../../../shared/ui/index.ts';
import { ControlButton } from '../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { pineDocument } from '../../model/instances.ts';
import { pineInputField } from '../../model/input-fields.ts';
import { PineEditor } from '../pine-editor/PineEditor.tsx';
import { IndicatorVisibility } from '../../../indicators/components/indicator-visibility/IndicatorVisibility.tsx';
import {
  instanceVisibility,
  withInstanceVisibility,
} from '../../../indicators/visibility.ts';
import './pine-settings.css';

export function PineSettings({
  instance,
  onChange,
  onClose,
  contextLabel,
  timeframe,
}: {
  instance: IndicatorInstance;
  onChange: (instance: IndicatorInstance) => void;
  onClose: () => void;
  contextLabel?: string;
  timeframe?: string;
}) {
  const { t } = useI18n();
  const document = pineDocument(instance);
  const [editor, setEditor] = useState(false);
  const [group, setGroup] = useState('');
  const groups = [
    ...new Set(document.inputs.map((input) => input.group || t('pineInputs'))),
  ];
  const activeGroup = groups.includes(group) ? group : groups[0];
  const [tab, setTab] = useState<'inputs' | 'visibility'>('inputs');
  const tabs = [
    { id: 'inputs', label: t('pineInputs') },
    { id: 'visibility', label: t('indicatorVisibility') },
  ] as const;

  return (
    <>
      <IndicatorSettingsFrame
        title={document.title}
        onClose={onClose}
        resetLabel={t('reset')}
        onReset={() =>
          onChange(
            tab === 'visibility'
              ? withInstanceVisibility(instance, { visible: true, timeframes: [] })
              : {
                  ...instance,
                  inputs: Object.fromEntries(
                    document.inputs.map((input) => [
                      input.id,
                      input.defval ?? input.sourceName ?? null,
                    ]),
                  ),
                  style: {},
                },
          )
        }
      >
        <div className="pine-settings__toolbar">
          <div
            role="tablist"
            aria-label={document.title}
            className="pine-settings__tabs"
          >
            {tabs.map((item, index) => (
              <ControlButton
                key={item.id}
                role="tab"
                aria-selected={tab === item.id}
                tabIndex={tab === item.id ? 0 : -1}
                className="pine-settings__tab"
                onClick={() => setTab(item.id)}
                onKeyDown={(event) => {
                  if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
                    const next =
                      event.key === 'Home'
                        ? 0
                        : event.key === 'End'
                          ? tabs.length - 1
                          : (index +
                              (event.key === 'ArrowRight' ? 1 : -1) +
                              tabs.length) %
                            tabs.length;
                    setTab(tabs[next]!.id);
                    const buttons =
                      event.currentTarget.parentElement?.querySelectorAll<HTMLElement>(
                        '[role="tab"]',
                      );
                    buttons?.[next]?.focus();
                  }
                }}
              >
                {item.label}
              </ControlButton>
            ))}
          </div>
          <Button
            variant="ghost"
            onPress={() => setEditor(true)}
          >
            <Code2 size={14} />
            {t('pineSource')}
          </Button>
        </div>
        {tab === 'visibility' ? (
          <ScrollArea
            label={t('indicatorVisibility')}
            className="pine-settings__fields pine-settings__fields--visibility"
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
          <>
            {groups.length > 1 && (
              <div className="pine-settings__group">
                <Select
                  label={t('pineInputGroup')}
                  value={activeGroup ?? ''}
                  options={groups.map((value) => ({ value, label: value }))}
                  onChange={setGroup}
                />
              </div>
            )}
            <ScrollArea
              label={t('pineInputs')}
              className="pine-settings__fields"
            >
              {document.inputs.length === 0 && (
                <p className="pine-settings__empty">{t('pineEmptyInputs')}</p>
              )}
              {document.inputs
                .filter((input) => (input.group || t('pineInputs')) === activeGroup)
                .map((input) => (
                  <IndicatorField
                    key={input.id}
                    input={pineInputField(input)}
                    value={
                      instance.inputs[input.id] ?? input.defval ?? input.sourceName ?? ''
                    }
                    onChange={(value) =>
                      onChange({
                        ...instance,
                        inputs: {
                          ...instance.inputs,
                          [input.id]: ['int', 'float', 'price', 'time'].includes(
                            input.kind,
                          )
                            ? Number(value)
                            : value,
                        },
                      })
                    }
                  />
                ))}
            </ScrollArea>
          </>
        )}
      </IndicatorSettingsFrame>
      {editor && (
        <PineEditor
          instance={instance}
          contextLabel={contextLabel}
          onApply={onChange}
          onClose={() => setEditor(false)}
        />
      )}
    </>
  );
}
