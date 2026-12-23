import { ListTree, Maximize, Minimize, MoreHorizontal, StepBack } from 'lucide-react';
import { useState } from 'react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import * as Menu from '../../../../../shared/ui/menu-parts/MenuParts.tsx';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { CHART_PLUGIN_ITEMS } from '../../../lib/chart-plugins/plugin-list.ts';
import { cn } from '../../../lib/utils.ts';
import { ChartLayoutGlyph } from '../chart-layout-glyph/ChartLayoutGlyph.tsx';
import { ToolbarTooltip } from '../chart-toolbar/ToolbarTooltip.tsx';
import {
  CHART_DROPDOWN,
  CHART_DROPDOWN_ITEM,
  CHART_ICON_CONTROL,
} from '../chartControlStyles.ts';
import { CHART_LAYOUTS, type ChartLayout } from '../chartLayouts.ts';
import { useObjectTreeStore } from '../object-tree-panel/objectTreeStore.ts';

/** Phone-only overflow for less frequently used chart toolbar actions. */
export function ChartToolbarOverflow({
  activePlugins,
  onTogglePlugin,
  replay,
  onToggleReplay,
  chartLayout,
  onChartLayoutChange,
  disableLayoutsAboveTwo,
  disableMultiChart,
  fullscreen,
  onToggleFullscreen,
}: {
  activePlugins: string[];
  onTogglePlugin?: (id: string) => void;
  replay?: { active: boolean; disabled: boolean };
  onToggleReplay: () => void;
  chartLayout: ChartLayout;
  onChartLayoutChange: (layout: ChartLayout) => void;
  disableLayoutsAboveTwo: boolean;
  disableMultiChart: boolean;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
}) {
  const text = useTerminalText();
  const [open, setOpen] = useState(false);
  const objectTree = useObjectTreeStore((state) => state.open);
  const toggleObjectTree = useObjectTreeStore((state) => state.toggle);
  const item = cn(CHART_DROPDOWN_ITEM, 'chart-toolbar-overflow__item');
  const heading = 'px-2 pb-0.5 pt-1.5 text-[10px] font-medium text-muted-foreground';
  const layouts = CHART_LAYOUTS.filter(
    (option) =>
      !(disableMultiChart && option.count > 1) &&
      !(disableLayoutsAboveTwo && option.count > 2),
  );

  return (
    <Menu.Root
      open={open}
      onOpenChange={setOpen}
    >
      <ToolbarTooltip content={text('More chart actions')}>
        <Menu.Trigger asChild>
          <ControlButton
            type="button"
            aria-label={text('More chart actions')}
            aria-haspopup="menu"
            aria-expanded={open}
            className={cn(CHART_ICON_CONTROL, 'chart-toolbar-overflow-trigger')}
          >
            <MoreHorizontal aria-hidden="true" />
          </ControlButton>
        </Menu.Trigger>
      </ToolbarTooltip>
      <Menu.Portal>
        <Menu.Content
          aria-label={text('More chart actions')}
          align="end"
          sideOffset={5}
          className={cn(CHART_DROPDOWN, 'chart-toolbar-menu chart-toolbar-overflow')}
        >
          {replay && (
            <Menu.Item
              className={cn(item, replay.active && 'text-primary')}
              disabled={replay.disabled}
              aria-pressed={replay.active}
              onSelect={onToggleReplay}
            >
              <StepBack aria-hidden="true" />
              <span className="flex-1">
                {text(replay.active ? 'Exit bar replay' : 'Open bar replay')}
              </span>
            </Menu.Item>
          )}
          <Menu.Item
            className={cn(item, objectTree && 'text-primary')}
            aria-pressed={objectTree}
            onSelect={toggleObjectTree}
          >
            <ListTree aria-hidden="true" />
            <span className="flex-1">{text('Object tree')}</span>
          </Menu.Item>
          <Menu.Item
            className={cn(item, fullscreen && 'text-primary')}
            aria-pressed={fullscreen}
            onSelect={onToggleFullscreen}
          >
            {fullscreen ? (
              <Minimize aria-hidden="true" />
            ) : (
              <Maximize aria-hidden="true" />
            )}
            <span className="flex-1">
              {text(fullscreen ? 'Exit fullscreen' : 'Enter fullscreen')}
            </span>
          </Menu.Item>
          {layouts.length > 1 && (
            <>
              <Menu.Separator className="my-1 border-border" />
              <div className={heading}>{text('Chart layouts')}</div>
              <Menu.RadioGroup
                value={chartLayout}
                onValueChange={(value) => onChartLayoutChange(value as ChartLayout)}
                aria-label={text('Chart layouts')}
              >
                {layouts.map((option) => (
                  <Menu.RadioItem
                    key={option.id}
                    value={option.id}
                    aria-label={text(option.label)}
                    className={cn(item, 'data-[state=checked]:text-primary')}
                  >
                    <span
                      className="chart-layout-menu-glyph"
                      aria-hidden="true"
                    >
                      <ChartLayoutGlyph layout={option.id} />
                    </span>
                    <span className="flex-1">{text(option.label)}</span>
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
            </>
          )}
          {onTogglePlugin && (
            <>
              <Menu.Separator className="my-1 border-border" />
              <div className={heading}>{text('Chart plugins')}</div>
              {CHART_PLUGIN_ITEMS.map(({ id, label }) => {
                const on = activePlugins.includes(id);

                return (
                  <ControlButton
                    key={id}
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={on}
                    onClick={() => onTogglePlugin(id)}
                    className={cn(item, on && 'bg-primary/10 text-primary')}
                  >
                    <span className="flex-1">{text(label)}</span>
                    {on && (
                      <span className="text-[10px] font-medium text-primary">
                        {text('ON')}
                      </span>
                    )}
                  </ControlButton>
                );
              })}
            </>
          )}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
