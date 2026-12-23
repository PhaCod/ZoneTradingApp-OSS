import { ControlButton } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { cn } from '../../../../lib/utils.ts';
import { DRAWING_WIDTHS } from '../../constants.ts';

export function WidthButtons({
  current,
  onPick,
}: {
  current: number;
  onPick: (w: number) => void;
}) {
  return (
    <div className="drawing-quick-settings__buttons">
      {DRAWING_WIDTHS.map((w) => (
        <ControlButton
          key={w}
          type="button"
          title={`${w}px`}
          onClick={() => onPick(w)}
          className={cn(
            'hover:bg-secondary',
            current === w ? 'bg-primary/15 text-primary' : 'text-muted-foreground',
          )}
        >
          <span
            className="block w-4 rounded-full bg-current"
            style={{ height: w }}
          />
        </ControlButton>
      ))}
    </div>
  );
}
