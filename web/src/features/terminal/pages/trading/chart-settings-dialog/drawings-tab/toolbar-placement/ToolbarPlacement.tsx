import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Columns2, Rows2 } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { ControlButton } from '../../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { cn } from '../../../../../lib/utils.ts';
import type { ChartPreferences } from '../../../../../hooks/useChartPreferences.ts';
import { useTerminalText } from '../../../../../i18n/useTerminalText.ts';
import { useUpdateChartPreferences } from '../../context.ts';
import './toolbar-placement.css';

const edges: Array<{
  value: ChartPreferences['drawingToolbarDock'];
  label: string;
  icon: LucideIcon;
}> = [
  { value: 'left', label: 'Left', icon: ArrowLeft },
  { value: 'top', label: 'Top', icon: ArrowUp },
  { value: 'bottom', label: 'Bottom', icon: ArrowDown },
  { value: 'right', label: 'Right', icon: ArrowRight },
];

/** A small layout diagram makes placement and orientation visible before closing settings. */
export function ToolbarPlacement({ prefs }: { prefs: ChartPreferences }) {
  const update = useUpdateChartPreferences();
  const text = useTerminalText();
  const vertical = prefs.drawingToolbarStick
    ? prefs.drawingToolbarDock === 'left' || prefs.drawingToolbarDock === 'right'
    : prefs.drawingToolbarOrientation === 'vertical';
  const options = prefs.drawingToolbarStick
    ? edges
    : [
        { value: 'horizontal', label: 'Horizontal', icon: Rows2 },
        { value: 'vertical', label: 'Vertical', icon: Columns2 },
      ];
  const value = prefs.drawingToolbarStick
    ? prefs.drawingToolbarDock
    : prefs.drawingToolbarOrientation;
  const select = (next: string) => {
    if (prefs.drawingToolbarStick) {
      const edge = next as ChartPreferences['drawingToolbarDock'];
      update({ drawingToolbarDock: edge });
    } else {
      update({
        drawingToolbarOrientation: next as ChartPreferences['drawingToolbarOrientation'],
      });
    }
  };

  return (
    <div className="toolbar-placement">
      <div
        className="toolbar-placement__diagram"
        aria-hidden="true"
      >
        <div className="toolbar-placement__grid" />
        <div
          className="toolbar-placement__rail"
          data-edge={prefs.drawingToolbarStick ? prefs.drawingToolbarDock : 'floating'}
          data-vertical={vertical}
        >
          {Array.from({ length: 5 }, (_, index) => (
            <i key={index} />
          ))}
        </div>
      </div>
      <div className="min-w-0 flex-1">
        <p className="toolbar-placement__title">
          {text(prefs.drawingToolbarStick ? 'Dock position' : 'Orientation')}
        </p>
        <p className="toolbar-placement__hint">
          {text(
            prefs.drawingToolbarStick
              ? 'Chart space adjusts to the selected edge.'
              : 'Drag the grip to place the toolbar anywhere inside the chart.',
          )}
        </p>
        <div
          role="radiogroup"
          aria-label={text(
            prefs.drawingToolbarStick ? 'Dock position' : 'Toolbar orientation',
          )}
          className="toolbar-placement__options"
        >
          {options.map(({ value: item, label, icon: Icon }, index) => (
            <ControlButton
              key={item}
              role="radio"
              aria-label={prefs.drawingToolbarStick ? item : text(item)}
              aria-checked={value === item}
              tabIndex={value === item ? 0 : -1}
              className={cn('toolbar-placement__option', value === item && 'is-selected')}
              onClick={() => select(item)}
              onKeyDown={(event) => {
                const step =
                  event.key === 'ArrowRight' || event.key === 'ArrowDown'
                    ? 1
                    : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
                      ? -1
                      : 0;
                if (!step) {
                  return;
                }
                event.preventDefault();
                event.stopPropagation();
                const target = options[(index + step + options.length) % options.length]!;
                select(target.value);
                const buttons =
                  event.currentTarget.parentElement!.querySelectorAll<HTMLButtonElement>(
                    '[role="radio"]',
                  );
                buttons[(index + step + options.length) % options.length]?.focus();
              }}
            >
              <Icon
                size={13}
                strokeWidth={1.5}
                aria-hidden="true"
              />
              {text(label)}
            </ControlButton>
          ))}
        </div>
      </div>
    </div>
  );
}
