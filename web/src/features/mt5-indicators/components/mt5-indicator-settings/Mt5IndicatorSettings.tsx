import { useContext, useEffect, useMemo, useState } from 'react';

import { FileButton } from '../../../../shared/ui/index.ts';
import { notifications } from '../../../../shared/lib/notifications.ts';
import type { JsonValue } from '../../../../shared/types/json.ts';
import { IndicatorField } from '../../../indicators/components/indicator-field/IndicatorField.tsx';
import { IndicatorSettingsFrame } from '../../../indicators/components/indicator-settings-frame/IndicatorSettingsFrame.tsx';
import type {
  IndicatorInput,
  IndicatorInstance,
} from '../../../indicators/registry/types.ts';
import { TerminalIndicatorContext } from '../../../terminal/integration/IndicatorContext.tsx';
import { useTerminalText } from '../../../terminal/i18n/useTerminalText.ts';
import { mt5IndicatorInputs, type BridgeInput } from '../../model/api.ts';
import {
  isMt5Indicator,
  mt5LibraryId,
  MT5_TEXT_SCALE,
  mt5Name,
  mt5ScreenPanels,
  mt5TextScale,
  mt5Values,
  withMt5ScreenPanels,
  withMt5TextScale,
  withMt5Values,
  type Mt5Value,
} from '../../model/instances.ts';
import {
  decodeMt5Text,
  parseSetFile,
  presetValues,
  typedValue,
} from '../../model/setFile.ts';
import { MT5_SETTINGS_EVENT } from './events.ts';
import './mt5-indicator-settings.css';

const KIND: Record<Exclude<BridgeInput['kind'], 'group'>, IndicatorInput['kind']> = {
  bool: 'boolean',
  number: 'number',
  color: 'color',
  text: 'text',
};

function fieldOf(input: BridgeInput): IndicatorInput {
  const kind = KIND[input.kind as keyof typeof KIND] ?? 'text';

  return {
    key: input.name,
    label: input.name,
    kind,
    defaultValue: typedValue(input, undefined),
    step: kind === 'number' && /^-?\d+$/.test(input.value.trim()) ? 1 : undefined,
  };
}

/** Listens for `openMt5IndicatorSettings` of its scope and edits that instance. */
export function Mt5IndicatorSettingsHost({
  scope,
  paneId,
}: {
  scope: string;
  paneId: string;
}) {
  const [instanceId, setInstanceId] = useState<string | null>(null);
  useEffect(() => {
    const show = (event: Event) => {
      const detail = (event as CustomEvent<{ scope: string; instanceId?: string }>)
        .detail;
      if (detail?.scope === scope && detail.instanceId) {
        setInstanceId(detail.instanceId);
      }
    };
    window.addEventListener(MT5_SETTINGS_EVENT, show);

    return () => window.removeEventListener(MT5_SETTINGS_EVENT, show);
  }, [scope]);

  return instanceId ? (
    <Mt5IndicatorSettings
      key={instanceId}
      paneId={paneId}
      instanceId={instanceId}
      onClose={() => setInstanceId(null)}
    />
  ) : null;
}

function Mt5IndicatorSettings({
  paneId,
  instanceId,
  onClose,
}: {
  paneId: string;
  instanceId: string;
  onClose: () => void;
}) {
  const context = useContext(TerminalIndicatorContext);
  const text = useTerminalText();
  const pane = context?.layout.panes.find((item) => item.id === paneId);
  const instance = pane?.indicators.find(
    (item) => item.id === instanceId && isMt5Indicator(item),
  );
  const libraryId = instance ? mt5LibraryId(instance) : null;
  const [inputs, setInputs] = useState<BridgeInput[] | null>(null);
  const [draft, setDraft] = useState<Record<string, Mt5Value>>(() =>
    instance ? mt5Values(instance) : {},
  );

  useEffect(() => {
    if (!libraryId) {
      return;
    }
    let live = true;
    mt5IndicatorInputs(libraryId)
      .then((result) => live && setInputs(result.inputs))
      .catch(() => live && setInputs([]));

    return () => {
      live = false;
    };
  }, [libraryId]);

  const groups = useMemo(() => {
    const result: { title: string; inputs: BridgeInput[] }[] = [];
    for (const input of inputs ?? []) {
      if (input.kind === 'group') {
        result.push({ title: input.name, inputs: [] });
        continue;
      }
      if (!result.length) {
        result.push({ title: '', inputs: [] });
      }
      result[result.length - 1]!.inputs.push(input);
    }

    return result.filter((group) => group.inputs.length);
  }, [inputs]);

  if (!context || !pane || !instance) {
    return null;
  }

  // Inputs are applied on close: each change restarts the indicator in MT5.
  const close = () => {
    const current = mt5Values(instance);
    const changed =
      Object.keys({ ...current, ...draft }).length !== Object.keys(current).length ||
      Object.entries(draft).some(([key, value]) => current[key] !== value);
    if (changed) {
      context.onChange(
        pane.id,
        pane.indicators.map((item) =>
          item.id === instance.id ? withMt5Values(item, draft) : item,
        ),
      );
    }
    onClose();
  };

  // Display only: applied at once, the MT5 run is not restarted.
  const setDisplay = (change: (item: IndicatorInstance) => IndicatorInstance) =>
    context.onChange(
      pane.id,
      pane.indicators.map((item) => (item.id === instance.id ? change(item) : item)),
    );
  const setTextScale = (scale: number) =>
    setDisplay((item) => withMt5TextScale(item, scale));

  const loadPreset = async (file: File) => {
    try {
      const preset = parseSetFile(decodeMt5Text(await file.arrayBuffer()));
      const values = presetValues(preset, inputs);
      if (!Object.keys(values).length) {
        notifications.warning(
          mt5Name(instance),
          text('The preset has no input of this indicator.'),
        );

        return;
      }
      setDraft(values);
    } catch {
      notifications.error(mt5Name(instance), text('The preset could not be read.'));
    }
  };

  return (
    <IndicatorSettingsFrame
      title={mt5Name(instance)}
      description={text(
        'Runs in your MT5 terminal; inputs apply when this dialog closes.',
      )}
      className="mt5-indicator-settings"
      onClose={close}
      onReset={() => {
        setDraft({});
        setDisplay((item) => withMt5ScreenPanels(withMt5TextScale(item, 1), true));
      }}
      resetLabel={text('Reset to indicator defaults')}
    >
      <div className="mt5-indicator-settings__body">
        <div className="mt5-indicator-settings__actions">
          <FileButton
            label={text('Load .set preset')}
            acceptedFileTypes={['.set']}
            onSelect={(file) => void loadPreset(file)}
          />
        </div>
        <section className="mt5-indicator-settings__group">
          <h3>{text('Display')}</h3>
          <IndicatorField
            input={{
              key: 'textScale',
              label: text('Text size (%)'),
              kind: 'number',
              defaultValue: 100,
              min: MT5_TEXT_SCALE.min * 100,
              max: MT5_TEXT_SCALE.max * 100,
              step: MT5_TEXT_SCALE.step * 100,
            }}
            value={Math.round(mt5TextScale(instance) * 100)}
            onChange={(value) => {
              if (typeof value === 'number' && Number.isFinite(value)) {
                setTextScale(value / 100);
              }
            }}
          />
          <IndicatorField
            input={{
              key: 'screenPanels',
              label: text('Show on-screen panels'),
              kind: 'boolean',
              defaultValue: true,
            }}
            value={mt5ScreenPanels(instance)}
            onChange={(value) =>
              setDisplay((item) => withMt5ScreenPanels(item, value === true))
            }
          />
        </section>
        {inputs === null ? (
          <p className="mt5-indicator-settings__note">{text('Loading inputs…')}</p>
        ) : groups.length ? (
          groups.map((group, index) => (
            <section
              key={`${group.title}:${index}`}
              className="mt5-indicator-settings__group"
            >
              {group.title && <h3>{group.title}</h3>}
              {group.inputs.map((input) => (
                <IndicatorField
                  key={input.name}
                  input={fieldOf(input)}
                  value={typedValue(input, draft[input.name]) as JsonValue}
                  onChange={(value) => {
                    if (
                      typeof value === 'string' ||
                      typeof value === 'number' ||
                      typeof value === 'boolean'
                    ) {
                      setDraft((current) => ({ ...current, [input.name]: value }));
                    }
                  }}
                />
              ))}
            </section>
          ))
        ) : (
          <p className="mt5-indicator-settings__note">
            {Object.keys(draft).length
              ? text(
                  'A preset is set. The inputs are listed after the indicator first runs in MT5.',
                )
              : text('The inputs are listed after the indicator first runs in MT5.')}
          </p>
        )}
      </div>
    </IndicatorSettingsFrame>
  );
}
