import type { ComponentProps } from 'react';
import { IndicatorSettingsFrame as SharedIndicatorSettingsFrame } from '../../../indicators/components/indicator-settings-frame/IndicatorSettingsFrame.tsx';
import { useTerminalText } from '../../i18n/useTerminalText.ts';

export function IndicatorSettingsFrame(
  props: ComponentProps<typeof SharedIndicatorSettingsFrame>,
) {
  const text = useTerminalText();

  return (
    <SharedIndicatorSettingsFrame
      {...props}
      resetLabel={props.resetLabel ? text(props.resetLabel) : undefined}
      description={props.description ? text(props.description) : undefined}
      doneLabel={text('Done')}
    />
  );
}
