import { useRef, useState } from 'react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { cn } from '../../../../lib/utils.ts';
import { DRAWING_COLORS } from '../../constants.ts';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';
import { useDismissChartDropdown } from '../../useDismissChartDropdown.ts';

export function ColorSwatches({
  current,
  onPick,
}: {
  current: string;
  onPick: (color: string) => void;
}) {
  const text = useTerminalText();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useDismissChartDropdown(open, root, () => setOpen(false));
  const palette = [
    ...new Set([
      ...DRAWING_COLORS,
      '#000000',
      '#131722',
      '#434651',
      '#b2b5be',
      '#e0e3eb',
      '#ff5252',
      '#ff7043',
      '#ffeb3b',
      '#cddc39',
      '#4caf50',
      '#00bcd4',
      '#2962ff',
      '#673ab7',
      '#ab47bc',
      '#e91e63',
      '#795548',
    ]),
  ];

  return (
    <div
      ref={root}
      className="relative flex items-center"
    >
      <ControlButton
        type="button"
        aria-label={text('Drawing color palette')}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="h-6 w-6 rounded-sm border border-border p-1"
        title={text('Drawing color')}
      >
        <span
          className="block h-full w-full rounded-sm"
          style={{ backgroundColor: current }}
        />
      </ControlButton>
      {open && (
        <div className="drawing-quick-settings__palette absolute left-0 top-full z-50 mt-1 w-48 p-2">
          <div className="grid grid-cols-8 gap-1">
            {palette.map((c) => (
              <ControlButton
                key={c}
                type="button"
                title={c}
                onClick={() => {
                  onPick(c);
                  setOpen(false);
                }}
                className={cn(
                  'h-4 w-4 rounded-sm border',
                  current === c
                    ? 'ring-2 ring-primary border-transparent'
                    : 'border-border/60',
                )}
                style={{ backgroundColor: c }}
              />
            ))}
          </div>
          <label className="mt-2 flex items-center justify-between border-t border-border pt-2 text-[11px] text-muted-foreground">
            {text('Custom color')}
            <ControlInput
              type="color"
              aria-label={text('Custom drawing color')}
              value={current.slice(0, 7)}
              onChange={(e) => onPick(e.target.value)}
              className="h-6 w-9 rounded-sm border border-border bg-background p-0.5"
            />
          </label>
        </div>
      )}
    </div>
  );
}
