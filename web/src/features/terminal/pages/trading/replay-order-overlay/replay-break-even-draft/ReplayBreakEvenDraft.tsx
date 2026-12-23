import { GripVertical, X } from 'lucide-react';
import { ControlButton } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { TerminalText } from '../../../../i18n/TerminalText.tsx';
import { smallButton } from '../styles.ts';
import type { Props } from './types.ts';

export function ReplayBreakEvenDraft({
  beDraft,
  beDraftY,
  colors,
  ready,
  committing,
  mode,
  beDrag,
  moveBeDraft,
  displayPrice,
  beDraftPnl,
  money,
  beDraftInvalid,
  applyBeDraft,
  setBeDraft,
}: Props) {
  return (
    <div
      data-replay-level="be-take-profit"
      data-replay-order={beDraft.level.id}
      className="pointer-events-auto absolute flex h-6 -translate-y-1/2 items-center overflow-hidden rounded-sm border border-dashed bg-card text-[10px] tabular-nums"
      style={{
        top: beDraftY,
        // Right of the plot so the draft never covers the entry label at BE.
        right: 80,
        borderColor: colors?.tpLine ?? '#089981',
        color: colors?.tpLine ?? '#089981',
      }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <ControlButton
        type="button"
        disabled={!ready || committing}
        aria-label={`Drag ${mode} TP at break-even ${beDraft.level.id}`}
        title="Drag to choose where the TP closes this position"
        className="flex h-full cursor-ns-resize touch-none items-center gap-1 px-1.5"
        onPointerDown={(event) => {
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          beDrag.current = event.pointerId;
        }}
        onPointerMove={moveBeDraft}
        onPointerUp={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
          }
          beDrag.current = null;
        }}
        onPointerCancel={() => {
          beDrag.current = null;
        }}
      >
        <GripVertical className="h-3 w-3" />
        <TerminalText label={'TP at BE'} /> {displayPrice(beDraft.price)}
        {beDraftPnl != null ? ` · ${money(beDraftPnl)}` : ''}
        {beDraftInvalid ? ' · Invalid level' : ''}
      </ControlButton>
      <ControlButton
        type="button"
        disabled={!ready || committing || !!beDraftInvalid}
        aria-label={`Apply ${mode} TP at break-even ${beDraft.level.id}`}
        className={smallButton}
        onClick={applyBeDraft}
      >
        <TerminalText label={'Apply'} />
      </ControlButton>
      <ControlButton
        type="button"
        aria-label={`Discard ${mode} TP at break-even ${beDraft.level.id}`}
        className={smallButton}
        onClick={() => setBeDraft(null)}
      >
        <X className="h-3 w-3" />
      </ControlButton>
    </div>
  );
}
