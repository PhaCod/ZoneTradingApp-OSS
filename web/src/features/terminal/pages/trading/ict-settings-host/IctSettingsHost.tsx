import { useEffect, useState } from 'react';
import { useIctSettings } from '../../../hooks/useIctSettings.ts';
import { useTradingStore } from '../../../services/store/store.tsx';
import { IctSettingsDialog } from '../ict-settings-dialog/IctSettingsDialog.tsx';

const OPEN_EVENT = 'open-ict-settings';

/** The editor lives with Indicators, independent of the native chart lifetime. */
export function IctSettingsHost({
  scope,
  timeframe,
}: {
  scope: string;
  timeframe?: string;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = (event: Event) => {
      if ((event as CustomEvent).detail === scope) {
        setOpen(true);
      }
    };
    window.addEventListener(OPEN_EVENT, show);

    return () => window.removeEventListener(OPEN_EVENT, show);
  }, [scope]);

  return open ? (
    <Editor
      scope={scope}
      timeframe={timeframe}
      onClose={() => setOpen(false)}
    />
  ) : null;
}

function Editor({
  scope,
  timeframe,
  onClose,
}: {
  scope: string;
  timeframe?: string;
  onClose: () => void;
}) {
  const { settings, update } = useIctSettings(scope);
  const symbols = useTradingStore((state) => state.symbols);

  return (
    <IctSettingsDialog
      open
      onClose={onClose}
      settings={settings}
      update={update}
      symbols={symbols}
      timeframe={timeframe}
    />
  );
}
