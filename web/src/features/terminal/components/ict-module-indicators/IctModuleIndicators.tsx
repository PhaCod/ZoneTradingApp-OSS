import type { ComponentProps } from 'react';
import { useMemo } from 'react';
import type { IndicatorInstance } from '../../../indicators/registry/types.ts';
import { ICT_MODULES, ictModuleSettings } from '../../lib/ict/modules.ts';
import { IctIndicator } from '../../pages/trading/ict-indicator/IctIndicator.tsx';

export function IctModuleIndicators({
  instances,
  ...props
}: ComponentProps<typeof IctIndicator> & { instances: readonly IndicatorInstance[] }) {
  const prepared = useMemo(
    () =>
      instances
        .filter((instance) => instance.enabled && instance.version === 1)
        .flatMap((instance) => {
          const definition = ICT_MODULES.find(
            (module) => module.id === instance.definitionId,
          );

          return definition
            ? [
                {
                  instance,
                  definition,
                  settings: ictModuleSettings(definition, instance.inputs.settings),
                },
              ]
            : [];
        }),
    [instances],
  );

  return prepared.map(({ instance, definition, settings }) => {
    return (
      <IctIndicator
        {...props}
        key={instance.id}
        module={definition}
        settingsOverride={settings}
      />
    );
  });
}
