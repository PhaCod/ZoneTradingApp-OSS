import { ControlButton } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import {
  drawingProjection,
  drawingProjectionPatch,
} from '../../../../lib/chart-plugins/drawing-tools/drawingProjection.ts';
import { cn } from '../../../../lib/utils.ts';
import { CurrentBarExtendIcon } from '../../chart-tool-icons/ChartToolIcons.tsx';
import type { DrawingLine } from '../../constants.ts';
import { DrawingNumber } from '../../drawing-number-input/DrawingNumberInput.tsx';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';

export function CurrentBarExtensionControl({
  drawing,
  onChange,
}: {
  drawing: DrawingLine;
  onChange: (patch: Partial<DrawingLine>) => void;
}) {
  const text = useTerminalText();
  const { enabled, bars } = drawingProjection(drawing);

  return (
    <div
      role="group"
      aria-label={text('Current bar extension')}
      className="inline-flex shrink-0 items-center overflow-hidden rounded border border-border/70"
    >
      <ControlButton
        type="button"
        aria-label={text('Extend from current bar')}
        aria-pressed={enabled}
        title={text('Extend from current bar')}
        onClick={() => onChange(drawingProjectionPatch(drawing, !enabled))}
        className={cn(
          'inline-flex h-6 min-h-0 w-6 min-w-0 items-center justify-center outline-none transition-colors hover:bg-secondary focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-foreground/30',
          enabled
            ? 'bg-secondary/60 text-foreground'
            : 'text-muted-foreground hover:text-foreground',
        )}
      >
        <CurrentBarExtendIcon className="h-4 w-4 shrink-0" />
      </ControlButton>
      {enabled && (
        <div className="flex h-6 items-center border-l border-border/70 px-0.5">
          <DrawingNumber
            label="Projection bars"
            value={bars}
            min={0}
            max={5000}
            onChange={(count) => onChange(drawingProjectionPatch(drawing, true, count))}
            className={cn(
              'h-5 min-w-0 rounded-sm border-transparent bg-transparent px-0.5 text-center text-foreground tabular-nums focus:border-border [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none',
              bars >= 1000 ? 'w-9' : bars >= 100 ? 'w-7' : 'w-5',
            )}
          />
        </div>
      )}
    </div>
  );
}
