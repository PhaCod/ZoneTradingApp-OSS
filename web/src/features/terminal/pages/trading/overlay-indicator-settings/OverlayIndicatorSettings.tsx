import { useEffect, useState } from 'react';
import {
  OVERLAY_NAMES,
  type OverlayKind,
} from '../../../lib/overlay-indicators/settings.ts';
import { OverlaySettingsEditor } from '../overlay-settings-editor/OverlaySettingsEditor.tsx';
import { OVERLAY_SETTINGS_EVENT } from './events.ts';

export { ExtraIndicatorSettingsButton } from '../overlay-indicator-settings-button/OverlayIndicatorSettingsButton.tsx';

export function ExtraIndicatorSettingsHost({ scope }: { scope: string }) {
  const [kind, setKind] = useState<OverlayKind | null>(null);
  useEffect(() => {
    const show = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail?.scope === scope && Object.hasOwn(OVERLAY_NAMES, detail.type)) {
        setKind(detail.type);
      }
    };
    window.addEventListener(OVERLAY_SETTINGS_EVENT, show);

    return () => window.removeEventListener(OVERLAY_SETTINGS_EVENT, show);
  }, [scope]);

  return kind ? (
    <OverlaySettingsEditor
      key={kind}
      kind={kind}
      scope={scope}
      onClose={() => setKind(null)}
    />
  ) : null;
}
