import { ICT_MODULE_SETTINGS_EVENT } from './events.ts';
import { useContext, useEffect, useState } from 'react';
import type { JsonObject } from '../../../../shared/types/json.ts';
import { TerminalIndicatorContext } from '../../integration/IndicatorContext.tsx';
import {
  ICT_MODULES,
  ictModuleDefaultSettings,
  ictModuleInputAllowed,
  ictModuleSettings,
} from '../../lib/ict/modules.ts';
import type { IctSettings } from '../../lib/ict/settings.ts';
import { useTradingStore } from '../../services/store/store.tsx';
import { IctSettingsDialog } from '../../pages/trading/ict-settings-dialog/IctSettingsDialog.tsx';

export function IctModuleSettingsHost({
  scope,
  paneId,
}: {
  scope: string;
  paneId: string;
}) {
  const context = useContext(TerminalIndicatorContext);
  const symbols = useTradingStore((state) => state.symbols);
  const [editing, setEditing] = useState<{
    definitionId: string;
    instanceId?: string;
  } | null>(null);
  useEffect(() => {
    const show = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (
        detail?.scope === scope &&
        ICT_MODULES.some((module) => module.id === detail.definitionId)
      ) {
        setEditing(detail);
      }
    };
    window.addEventListener(ICT_MODULE_SETTINGS_EVENT, show);

    return () => window.removeEventListener(ICT_MODULE_SETTINGS_EVENT, show);
  }, [scope]);
  const pane = context?.layout.panes.find((item) => item.id === paneId);
  const definition = ICT_MODULES.find((module) => module.id === editing?.definitionId);
  if (!editing || !definition || !pane || !context) {
    return null;
  }
  const instance = editing.instanceId
    ? pane.indicators.find((item) => item.id === editing.instanceId)
    : pane.indicators.find((item) => item.definitionId === definition.id);
  // A module configured before it is added starts from the new-instance defaults.
  const settings = instance
    ? ictModuleSettings(definition, instance.inputs.settings)
    : ictModuleDefaultSettings(definition);
  const update = (patch: Partial<IctSettings>) => {
    const next = {
      ...settings,
      ...patch,
      inputs: { ...settings.inputs, ...patch.inputs },
    };
    const record = instance
      ? {
          ...instance,
          inputs: { ...instance.inputs, settings: next as unknown as JsonObject },
        }
      : {
          id: crypto.randomUUID(),
          definitionId: definition.id,
          version: 1,
          enabled: false,
          inputs: { settings: next as unknown as JsonObject },
          style: {},
        };
    context.onChange(
      pane.id,
      instance
        ? pane.indicators.map((item) => (item.id === instance.id ? record : item))
        : [...pane.indicators, record],
    );
    if (!editing.instanceId) {
      setEditing({ ...editing, instanceId: record.id });
    }
  };

  return (
    <IctSettingsDialog
      key={instance?.id ?? definition.id}
      open
      onClose={() => setEditing(null)}
      title={definition.name}
      settings={settings}
      update={update}
      symbols={symbols}
      inputGroups={definition.groups}
      lineKeys={definition.lines}
      styleGroups={definition.styles}
      inputAllowed={(key) => ictModuleInputAllowed(definition, key)}
      initialTab={definition.lines.length ? 'lines' : 'inputs'}
      timeframe={pane.timeframe}
    />
  );
}
