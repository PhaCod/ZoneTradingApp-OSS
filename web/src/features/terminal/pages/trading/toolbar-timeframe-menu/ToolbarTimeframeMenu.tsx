import { Check, ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import * as Menu from '../../../../../shared/ui/menu-parts/MenuParts.tsx';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { cn } from '../../../lib/utils.ts';
import {
  CHART_CONTROL,
  CHART_DROPDOWN,
  CHART_DROPDOWN_ITEM,
} from '../chartControlStyles.ts';
import type { Timeframe } from '../constants.ts';
import { ToolbarTooltip } from '../chart-toolbar/ToolbarTooltip.tsx';

/** Phone timeframe picker: one trigger for the configured toolbar subset. */
export function ToolbarTimeframeMenu({
  timeframe,
  timeframes,
  onChange,
}: {
  timeframe: Timeframe;
  timeframes: readonly Timeframe[];
  onChange: (timeframe: Timeframe) => void;
}) {
  const text = useTerminalText();
  const [open, setOpen] = useState(false);
  const label = `${text('Timeframe')}: ${timeframe}`;

  return (
    <Menu.Root
      open={open}
      onOpenChange={setOpen}
    >
      <ToolbarTooltip content={label}>
        <Menu.Trigger asChild>
          <ControlButton
            type="button"
            aria-label={label}
            aria-haspopup="menu"
            aria-expanded={open}
            className={cn(
              CHART_CONTROL,
              'chart-toolbar-timeframe-menu bg-primary/10 text-primary',
            )}
          >
            {timeframe}
            <ChevronDown aria-hidden="true" />
          </ControlButton>
        </Menu.Trigger>
      </ToolbarTooltip>
      <Menu.Portal>
        <Menu.Content
          aria-label={text('Timeframe')}
          align="start"
          sideOffset={5}
          className={cn(CHART_DROPDOWN, 'chart-toolbar-menu min-w-28')}
        >
          <Menu.RadioGroup
            value={timeframe}
            onValueChange={(value) => onChange(value as Timeframe)}
          >
            {timeframes.map((tf) => (
              <Menu.RadioItem
                key={tf}
                value={tf}
                className={cn(CHART_DROPDOWN_ITEM, 'data-[state=checked]:text-primary')}
              >
                <span className="flex-1">{tf}</span>
                {tf === timeframe && <Check className="h-3.5 w-3.5" />}
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
