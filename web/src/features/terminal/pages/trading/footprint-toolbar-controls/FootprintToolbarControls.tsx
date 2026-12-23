import { Check, Maximize2, RefreshCw, Rows3 } from 'lucide-react';
import { useRef, useState } from 'react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import * as DropdownMenu from '../../../../../shared/ui/menu-parts/MenuParts.tsx';
import { cn } from '../../../lib/utils.ts';
import {
  CHART_CONTROL,
  CHART_DROPDOWN,
  CHART_DROPDOWN_ITEM,
  CHART_ICON_CONTROL,
} from '../chartControlStyles.ts';
import { setFootprintRows, useFootprintState } from '../footprintState.ts';
import { useDismissChartDropdown } from '../useDismissChartDropdown.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { Tooltip } from '../../../../../shared/ui/tooltip/Tooltip.tsx';

const RAIL_BUTTON = 'drawing-tool-rail__button';

export function FootprintToolbarControls({
  scope,
  compact = false,
  vertical = false,
}: {
  scope: string;
  compact?: boolean;
  vertical?: boolean;
}) {
  // A vertical rail is only an icon wide: text labels would be clipped there.
  compact = compact || vertical;
  const state = useFootprintState(scope);
  const text = useTerminalText();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useDismissChartDropdown(open, trigger, () => setOpen(false), content);
  const values = [0, 1, 2, 5, 10, 25, 50, 100, 250, 500, 1000];
  if (!values.includes(state.rowTicks)) {
    values.push(state.rowTicks);
  }
  const source = state.description.includes('quote tick')
    ? text(compact ? 'Tick est.' : 'Tick estimate')
    : state.description.includes('Mixed')
      ? text(compact ? 'Mixed est.' : 'Mixed estimate')
      : state.description
        ? text('Trade volume')
        : '';
  const loadingMatch = state.status.match(/^Loading (\d+)\/(\d+)$/);
  const status = loadingMatch
    ? `${text('Loading')} ${loadingMatch[1]}/${loadingMatch[2]}`
    : text(state.status);

  return (
    <div
      role="group"
      aria-label={text('Footprint controls')}
      className={cn(
        'inline-flex shrink-0 max-w-full items-center',
        // On a rail the buttons use the rail's own size so they line up with its tools.
        vertical ? 'flex-col gap-0' : 'min-h-8 flex-wrap gap-x-1.5 gap-y-0.5 px-1',
      )}
    >
      {!compact && (
        <span className="text-[11px] font-medium text-foreground">Footprint</span>
      )}
      <DropdownMenu.Root
        modal={false}
        open={open}
        onOpenChange={setOpen}
      >
        <Tooltip
          content={text(
            'Price-level grouping; rows expand as needed to keep numbers readable',
          )}
          inline
        >
          <DropdownMenu.Trigger
            ref={trigger}
            type="button"
            aria-label={text('Footprint row ticks')}
            className={cn(
              vertical ? RAIL_BUTTON : CHART_CONTROL,
              open && !vertical && 'bg-primary/10 text-primary',
            )}
          >
            {vertical ? (
              <Rows3 className="drawing-tool-rail__icon" />
            ) : state.rowTicks === 0 ? (
              text('Auto')
            ) : (
              `${state.rowTicks} ${text('ticks')}`
            )}
          </DropdownMenu.Trigger>
        </Tooltip>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            ref={content}
            side={vertical ? 'right' : 'top'}
            align="start"
            sideOffset={5}
            collisionPadding={8}
            className={cn(CHART_DROPDOWN, 'min-w-40')}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              trigger.current?.blur();
            }}
          >
            <DropdownMenu.RadioGroup
              value={String(state.rowTicks)}
              onValueChange={(value) => setFootprintRows(scope, Number(value))}
            >
              {values.map((n) => (
                <DropdownMenu.RadioItem
                  key={n}
                  value={String(n)}
                  className={cn(
                    CHART_DROPDOWN_ITEM,
                    'cursor-pointer data-[state=checked]:text-primary',
                  )}
                >
                  <span className="flex-1">
                    {n === 0
                      ? text('Auto rows')
                      : `${n} ${text(n === 1 ? 'tick' : 'ticks')} / ${text('row')}`}
                  </span>
                  <DropdownMenu.ItemIndicator>
                    <Check className="h-3.5 w-3.5" />
                  </DropdownMenu.ItemIndicator>
                </DropdownMenu.RadioItem>
              ))}
            </DropdownMenu.RadioGroup>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {source && (
        <Tooltip
          content={text(state.description)}
          inline
        >
          <span
            className={cn('text-[10px] text-muted-foreground', vertical && 'sr-only')}
          >
            {compact ? source.replace('estimate', 'est.') : source}
          </span>
        </Tooltip>
      )}
      <Tooltip
        content={status}
        inline
      >
        <span
          role="status"
          aria-label={text('Footprint data status')}
          className={cn(
            'truncate text-[10px] text-muted-foreground',
            vertical ? 'max-w-20' : 'max-w-32',
            compact && 'sr-only',
          )}
        >
          {status}
        </span>
      </Tooltip>
      {state.needsFit && (
        <ControlButton
          type="button"
          aria-label={text('Fit footprint columns')}
          title={text('Fit footprint columns')}
          className={vertical ? RAIL_BUTTON : CHART_ICON_CONTROL}
          onClick={() => state.fit?.()}
          disabled={!state.fit}
        >
          <Maximize2 className={vertical ? 'drawing-tool-rail__icon' : 'h-3.5 w-3.5'} />
        </ControlButton>
      )}
      {state.canRetry && (
        <ControlButton
          type="button"
          aria-label={text('Retry footprint data')}
          title={text('Retry footprint data')}
          className={vertical ? RAIL_BUTTON : CHART_ICON_CONTROL}
          onClick={() => state.retry?.()}
          disabled={!state.retry}
        >
          <RefreshCw className={vertical ? 'drawing-tool-rail__icon' : 'h-3.5 w-3.5'} />
        </ControlButton>
      )}
    </div>
  );
}
