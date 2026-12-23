import { useContext } from 'react';
import type { JsonObject } from '../../../shared/types/json.ts';
import { TerminalIndicatorContext } from './IndicatorContext.tsx';

/** Advanced engines retain their legacy settings schemas inside pane instances. */
export function useAdvancedIndicatorSetting(kind: string, scope: string) {
  const context = useContext(TerminalIndicatorContext);
  const paneId = scope.startsWith('pane:') ? scope.slice(5) : undefined;
  const pane = context?.layout.panes.find((item) => item.id === paneId);
  const instance = pane?.indicators.find(
    (item) => item.definitionId === `legacy.${kind}`,
  );
  const settings = instance?.inputs.settings;

  return {
    raw: settings && typeof settings === 'object' ? JSON.stringify(settings) : null,
    update:
      pane && context
        ? (serialized: string) => {
            const inputs = {
              ...instance?.inputs,
              settings: JSON.parse(serialized) as JsonObject,
            };
            const next = instance
              ? { ...instance, inputs }
              : {
                  id: crypto.randomUUID(),
                  definitionId: `legacy.${kind}`,
                  version: 1,
                  enabled: false,
                  inputs,
                  style: {},
                };
            context.onChange(
              pane.id,
              instance
                ? pane.indicators.map((item) => (item.id === instance.id ? next : item))
                : [...pane.indicators, next],
            );
          }
        : null,
  };
}
