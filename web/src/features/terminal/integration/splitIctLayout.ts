import type { JsonObject } from '../../../shared/types/json.ts';
import type { LayoutDocument } from '../../workspaces/types.ts';
import { ICT_MODULES, splitIctBundle } from '../lib/ict/modules.ts';

/** Upgrade ZoneTrading layout instances only; original OpenCharts records are untouched. */
export function splitIctLayout(layout: LayoutDocument): LayoutDocument {
  let changed = false;
  const panes = layout.panes.map((pane) => {
    const bundles = pane.indicators.filter(
      (instance) => instance.definitionId === 'legacy.ICT' && instance.version === 1,
    );
    if (
      !bundles.length ||
      pane.indicators.length + bundles.length * (ICT_MODULES.length - 1) > 100
    ) {
      return pane;
    }
    changed = true;

    return {
      ...pane,
      indicators: pane.indicators.flatMap((instance) =>
        instance.definitionId === 'legacy.ICT' && instance.version === 1
          ? splitIctBundle(instance)
          : [instance],
      ),
      extensions: {
        ...pane.extensions,
        ictBundleSources: [
          ...(Array.isArray(pane.extensions?.ictBundleSources)
            ? pane.extensions.ictBundleSources
            : []),
          ...(bundles as unknown as JsonObject[]),
        ],
      },
    };
  });

  return changed ? { ...layout, panes } : layout;
}
