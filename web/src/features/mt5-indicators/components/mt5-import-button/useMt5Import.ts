import { useCallback, useContext, useRef, useState } from 'react';

import { notifications } from '../../../../shared/lib/notifications.ts';
import { TerminalIndicatorContext } from '../../../terminal/integration/IndicatorContext.tsx';
import { useTerminalText } from '../../../terminal/i18n/useTerminalText.ts';
import { importDroppedFiles, isMt5File } from '../../model/importFiles.ts';
import { addToMt5Library, useMt5Library } from '../../model/library.ts';

/**
 * Imports .ex5 indicators (uploaded to the account's library) and their .set
 * presets into one pane. Shared by the chart drop zone and the import button.
 */
export function useMt5Import(paneId: string | undefined, enabled: boolean) {
  const context = useContext(TerminalIndicatorContext);
  const library = useMt5Library(enabled);
  const text = useTerminalText();
  const [busy, setBusy] = useState(false);
  const latest = useRef({ context, library, text });
  latest.current = { context, library, text };

  const importFiles = useCallback(
    async (files: readonly File[]): Promise<boolean> => {
      const { context: current, library: items, text: say } = latest.current;
      const pane = current?.layout.panes.find((item) => item.id === paneId);
      if (!current || !pane) {
        return false;
      }
      if (!files.some((file) => isMt5File(file.name))) {
        notifications.warning(
          say('MT5 indicators'),
          say('Drop an MT5 indicator (.ex5) and, optionally, its preset (.set).'),
        );

        return false;
      }
      setBusy(true);
      try {
        const result = await importDroppedFiles(files, pane.indicators, items);
        result.added.forEach(addToMt5Library);
        // The pane may have changed during the upload: merge, never replace.
        const fresh = latest.current.context?.layout.panes.find(
          (item) => item.id === pane.id,
        );
        const known = new Set(pane.indicators.map((instance) => instance.id));
        const changed = new Map(
          result.instances
            .filter((instance) => known.has(instance.id))
            .map((instance) => [instance.id, instance]),
        );
        const added = result.instances.filter((instance) => !known.has(instance.id));
        latest.current.context?.onChange(pane.id, [
          ...(fresh?.indicators ?? pane.indicators).map(
            (instance) => changed.get(instance.id) ?? instance,
          ),
          ...added,
        ]);
        const summary = [
          result.added.length
            ? say('{count} indicator(s) added').replace(
                '{count}',
                String(result.added.length),
              )
            : '',
          result.presets
            ? say('{count} preset(s) applied').replace('{count}', String(result.presets))
            : '',
          result.ignored.length ? `${say('Ignored')}: ${result.ignored.join(', ')}` : '',
        ]
          .filter(Boolean)
          .join(' · ');
        notifications[result.added.length || result.presets ? 'success' : 'warning'](
          say('MT5 indicators'),
          summary || say('No MT5 indicator was found in the dropped files.'),
        );

        return result.added.length > 0 || result.presets > 0;
      } catch (error) {
        const code = (error as { code?: string }).code;
        notifications.error(
          say('MT5 indicators'),
          code === 'file_size'
            ? say('The indicator file is larger than 16 MB.')
            : code === 'not_ex5'
              ? say('Only compiled MT5 indicators (.ex5) can be uploaded.')
              : say('The MT5 indicator could not be uploaded.'),
        );

        return false;
      } finally {
        setBusy(false);
      }
    },
    [paneId],
  );

  return { importFiles, busy };
}
