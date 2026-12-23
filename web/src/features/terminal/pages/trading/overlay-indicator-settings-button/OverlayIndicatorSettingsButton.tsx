import { Settings2 } from 'lucide-react';
import { Tooltip } from '../../../../../shared/ui/index.ts';
import './overlay-indicator-settings-button.css';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import type { IndicatorType } from '../../../lib/indicators.ts';
import { OVERLAY_NAMES } from '../../../lib/overlay-indicators/settings.ts';
import { cn } from '../../../lib/utils.ts';
import { CHART_ICON_CONTROL } from '../chartControlStyles.ts';
import { OVERLAY_SETTINGS_EVENT } from '../overlay-indicator-settings/events.ts';

export function ExtraIndicatorSettingsButton({
  type,
  scope,
  onOpened,
}: {
  type: IndicatorType;
  scope: string;
  onOpened: () => void;
}) {
  if (type !== 'ICT_HTF' && type !== 'DYNAMIC_PROFILE' && type !== 'SMC_FUSION') {
    return null;
  }

  return (
    <Tooltip
      content={`${OVERLAY_NAMES[type]} settings`}
      placement="top"
      delay={180}
      closeDelay={0}
      offset={6}
      wrapTrigger
      triggerClassName="overlay-indicator-settings-button__trigger"
    >
      <ControlButton
        type="button"
        aria-label={`Configure ${OVERLAY_NAMES[type]}`}
        onClick={() => {
          window.dispatchEvent(
            new CustomEvent(OVERLAY_SETTINGS_EVENT, { detail: { type, scope } }),
          );
          onOpened();
        }}
        className={cn(CHART_ICON_CONTROL, 'overlay-indicator-settings-button')}
      >
        <Settings2
          size={13}
          strokeWidth={1.7}
          aria-hidden="true"
        />
      </ControlButton>
    </Tooltip>
  );
}
