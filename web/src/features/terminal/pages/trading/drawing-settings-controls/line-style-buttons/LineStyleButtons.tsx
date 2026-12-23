import { ControlButton } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { cn } from '../../../../lib/utils.ts';
import type { DrawingLineStyle } from '../../constants.ts';

export function LineStyleButtons({
  current,
  onPick,
}: {
  current: DrawingLineStyle;
  onPick: (s: DrawingLineStyle) => void;
}) {
  return (
    <div className="drawing-quick-settings__buttons">
      {LINE_STYLES.map(({ style, dash }) => (
        <ControlButton
          key={style}
          type="button"
          title={style}
          onClick={() => onPick(style)}
          className={cn(
            'hover:bg-secondary',
            current === style ? 'bg-primary/15 text-primary' : 'text-muted-foreground',
          )}
        >
          <svg
            width="20"
            height="4"
            viewBox="0 0 20 4"
            aria-hidden="true"
          >
            <line
              x1="1"
              y1="2"
              x2="19"
              y2="2"
              stroke="currentColor"
              strokeWidth="2"
              strokeDasharray={dash || undefined}
            />
          </svg>
        </ControlButton>
      ))}
    </div>
  );
}

const LINE_STYLES: Array<{ style: DrawingLineStyle; dash: string }> = [
  { style: 'solid', dash: '' },
  { style: 'dashed', dash: '6 4' },
  { style: 'dotted', dash: '2 3' },
  { style: 'dash-dot', dash: '6 3 1 3' },
];
