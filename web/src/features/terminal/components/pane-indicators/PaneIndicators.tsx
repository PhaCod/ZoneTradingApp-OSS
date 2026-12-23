import { useContext, useMemo } from 'react';

import { openIctModuleSettings } from '../ict-module-settings-host/events.ts';

import { ICT_MODULES, ictModuleDefaultSettings } from '../../lib/ict/modules.ts';
import { WITHDRAWN_INDICATORS, type IndicatorType } from '../../lib/indicators.ts';
import type { JsonObject } from '../../../../shared/types/json.ts';

import { IctModuleSettingsHost } from '../ict-module-settings-host/IctModuleSettingsHost.tsx';

import {
  IndicatorManager,
  type IndicatorExtension,
} from '../../../indicators/components/indicator-manager/IndicatorManager.tsx';

import { IndicatorIcon } from '../../pages/trading/chart-tool-icons/ChartToolIcons.tsx';

import { TerminalIndicatorContext } from '../../integration/IndicatorContext.tsx';

import { IctSettingsHost } from '../../pages/trading/ict-settings-host/IctSettingsHost.tsx';

import { openIctSettings } from '../../pages/trading/ict-settings-host/helpers.ts';

import { ExtraIndicatorSettingsHost } from '../../pages/trading/overlay-indicator-settings/OverlayIndicatorSettings.tsx';

import { useMt5IndicatorAccess } from '../../../mt5-indicators/model/access.ts';
import { Mt5IndicatorSettingsHost } from '../../../mt5-indicators/components/mt5-indicator-settings/Mt5IndicatorSettings.tsx';
import { openMt5IndicatorSettings } from '../../../mt5-indicators/components/mt5-indicator-settings/events.ts';
import {
  MT5_PREFIX,
  isMt5Indicator,
  mt5LibraryId,
  mt5Name,
} from '../../../mt5-indicators/model/instances.ts';
import { useMt5Library } from '../../../mt5-indicators/model/library.ts';
import { Mt5ImportButton } from '../../../mt5-indicators/components/mt5-import-button/Mt5ImportButton.tsx';
import { Mt5ImportHost } from '../../../mt5-indicators/components/mt5-import-dialog/Mt5ImportDialog.tsx';
import { isMt5ChartSource } from '../../../market-data/source.ts';

/* ========================================
   Stable extension definitions
   ======================================== */

// Withdrawn ones (WITHDRAWN_INDICATORS) are listed only for panes that use them.
const EXTRA_INDICATORS = [
  ['ICT_HTF', 'ICT HTF Candles'],
  ['DYNAMIC_PROFILE', 'Dynamic Profile'],
  ['SMC_FUSION', 'SMC Fusion'],
] as const;

const INDICATOR_TRIGGER_ICON = <IndicatorIcon />;

/* ========================================
   Pane indicators
   ======================================== */

export function PaneIndicators({
  paneId,
  scope = 'single',
  compact = false,
}: {
  paneId?: string;
  scope?: string;
  compact?: boolean;
}) {
  const context = useContext(TerminalIndicatorContext);

  const pane = context?.layout.panes.find(
    (item) => item.id === (paneId ?? context.layout.activePaneId),
  );

  const hasLegacyICT =
    pane?.indicators.some((instance) => instance.definitionId === 'legacy.ICT') ?? false;
  const withdrawnInUse = (pane?.indicators ?? [])
    .map((instance) => instance.definitionId.replace(/^legacy\./, ''))
    .filter((type) => WITHDRAWN_INDICATORS.has(type as IndicatorType))
    .sort()
    .join(',');
  // Imported MT5 indicators exist only on MT5 charts: other sources hide them
  // (they stay saved on the pane) and offer no import.
  const mt5Allowed = useMt5IndicatorAccess() && !!pane && isMt5ChartSource(pane.symbol);
  const mt5Library = useMt5Library(mt5Allowed);
  // Uploaded MT5 indicators plus any the pane already uses (e.g. before the list loads).
  const mt5Entries = useMemo(() => {
    const names = new Map(mt5Library.map((item) => [item.id, item.name]));
    for (const instance of pane?.indicators ?? []) {
      if (isMt5Indicator(instance) && !names.has(mt5LibraryId(instance))) {
        names.set(mt5LibraryId(instance), mt5Name(instance));
      }
    }

    return [...names].map(([id, name]) => `${id}\u0000${name}`).join('\u0001');
  }, [mt5Library, pane?.indicators]);

  /* ========================================
     Memoized extensions

     Không tạo lại extensions khi chỉ
     thay đổi visibility hoặc settings.
   ======================================== */

  const extensions = useMemo<IndicatorExtension[]>(
    () => [
      ...ICT_MODULES.map((module) => ({
        id: module.id,
        name: module.name,
        allowMultiple: true,
        configure: (instanceId?: string) =>
          openIctModuleSettings(scope, module.id, instanceId),
        createInputs: () => ({
          settings: ictModuleDefaultSettings(module) as unknown as JsonObject,
        }),
      })),

      ...(hasLegacyICT
        ? [
            {
              id: 'legacy.ICT',
              name: 'ICT (legacy bundle)',
              configure: () => openIctSettings(scope),
            },
          ]
        : []),

      ...EXTRA_INDICATORS.filter(
        ([type]) => !WITHDRAWN_INDICATORS.has(type) || withdrawnInUse.includes(type),
      ).map(([type, name]) => ({
        id: `legacy.${type}`,
        name,

        configure: () => {
          window.dispatchEvent(
            new CustomEvent('open-overlay-indicator-settings', {
              detail: {
                type,
                scope,
              },
            }),
          );
        },
      })),

      ...(mt5Allowed && mt5Entries
        ? mt5Entries.split('\u0001').map((entry) => {
            const [id, name] = entry.split('\u0000') as [string, string];

            return {
              id: `${MT5_PREFIX}${id}`,
              name: `MT5 · ${name.replace(/\.ex5$/i, '')}`,
              allowMultiple: true,
              configure: (instanceId?: string) =>
                openMt5IndicatorSettings(scope, instanceId),
              createInputs: () => ({ name, values: {} }),
            };
          })
        : []),
    ],
    [scope, hasLegacyICT, withdrawnInUse, mt5Allowed, mt5Entries],
  );

  if (!context || !pane) {
    return null;
  }

  return (
    <>
      <IctSettingsHost
        scope={scope}
        timeframe={pane.timeframe}
      />

      <IctModuleSettingsHost
        scope={scope}
        paneId={pane.id}
      />

      <ExtraIndicatorSettingsHost scope={scope} />

      {mt5Allowed && (
        <>
          <Mt5IndicatorSettingsHost
            scope={scope}
            paneId={pane.id}
          />
          <Mt5ImportHost paneId={pane.id} />
        </>
      )}

      <IndicatorManager
        contextLabel={`${pane.symbol} · ${pane.timeframe}`}
        timeframe={pane.timeframe}
        compact={compact}
        className={compact ? 'pane-control pane-control--icon' : undefined}
        triggerIcon={INDICATOR_TRIGGER_ICON}
        instances={
          mt5Allowed
            ? pane.indicators
            : pane.indicators.filter((instance) => !isMt5Indicator(instance))
        }
        extensions={extensions}
        headerActions={
          mt5Allowed ? (
            <Mt5ImportButton
              paneId={pane.id}
              className="indicator-manager__pine"
            />
          ) : undefined
        }
        onChange={(instances) => {
          const seen = new Set<string>();
          const hidden = mt5Allowed
            ? []
            : pane.indicators.filter((instance) => isMt5Indicator(instance));

          context.onChange(
            pane.id,
            [...instances, ...hidden].filter((instance) => {
              if (!instance.definitionId.startsWith('legacy.')) {
                return true;
              }

              if (seen.has(instance.definitionId)) {
                return false;
              }

              seen.add(instance.definitionId);

              return true;
            }),
          );
        }}
      />
    </>
  );
}
