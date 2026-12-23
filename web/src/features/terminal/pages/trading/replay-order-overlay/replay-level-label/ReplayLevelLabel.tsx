import { GripVertical, Pencil, X } from 'lucide-react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { cn } from '../../../../lib/utils.ts';
import { PartialCloseControl } from '../../partial-close-control/PartialCloseControl.tsx';
import { TPLevelSettings } from '../../tp-level-settings/TPLevelSettings.tsx';
import { TerminalText } from '../../../../i18n/TerminalText.tsx';
import { smallButton } from '../styles.ts';
import type { Props } from './types.ts';

export function ReplayLevelLabel({
  level,
  y,
  labelMarginLeft,
  ready,
  committing,
  mode,
  beginDrag,
  finishDrag,
  setTpEdit,
  displayPrice,
  tpEdit,
  currentPreview,
  invalidPreview,
  projected,
  money,
  item,
  applyTpEdit,
  execution,
  priceOffset,
  book,
  symbol,
  execute,
  setEditItem,
  p,
  breakEven,
  act,
}: Props) {
  return (
    <div
      key={level.key}
      data-replay-level={level.field}
      data-replay-order={level.id}
      className="pointer-events-auto absolute flex h-6 -translate-y-1/2 items-center overflow-hidden rounded-sm border bg-card text-[10px] tabular-nums"
      style={{
        top: y,
        left: labelMarginLeft,
        borderColor: level.color,
        color: level.color,
      }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <ControlButton
        type="button"
        disabled={!ready || committing}
        aria-label={`Drag ${mode} ${level.field} ${level.id}`}
        title={
          level.field === 'entry'
            ? 'Drag toward profit to set TP, or toward loss to set SL'
            : level.field === 'price'
              ? 'Drag to move pending entry'
              : 'Drag to edit this level'
        }
        className="flex h-full cursor-ns-resize touch-none items-center gap-1 px-1.5 disabled:opacity-80"
        onPointerDown={(event) =>
          beginDrag(event, level, level.field === 'entry' ? 'auto' : 'move')
        }
        onPointerUp={() => finishDrag()}
        onPointerCancel={() => finishDrag(true)}
        onLostPointerCapture={() => finishDrag(true)}
        onDoubleClick={() => {
          if (level.field === 'takeProfit' && ready && !committing) {
            setTpEdit({ key: level.key, value: displayPrice(level.price) });
          }
        }}
      >
        <GripVertical className="h-3 w-3" />
        {tpEdit?.key === level.key ? null : level.title}
        {currentPreview && (
          <span
            className={
              invalidPreview
                ? 'text-amber-600'
                : currentPreview.field === 'stopLoss'
                  ? 'text-sell'
                  : 'text-buy'
            }
          >
            ·{' '}
            {currentPreview.field === 'stopLoss'
              ? 'SL'
              : currentPreview.field === 'takeProfit'
                ? 'TP'
                : currentPreview.field === 'breakEvenTrigger'
                  ? 'BE trigger'
                  : 'Entry'}{' '}
            {displayPrice(currentPreview.price)}
            {projected != null ? ` · ${money(projected)}` : ''}
            {invalidPreview ? ' · Invalid level' : ''}
          </span>
        )}
      </ControlButton>
      {level.field === 'takeProfit' && item && tpEdit?.key === level.key && (
        <ControlInput
          autoFocus
          aria-label={`Quick ${mode} TP price ${level.id}`}
          type="number"
          step="any"
          value={tpEdit.value}
          onChange={(event) => setTpEdit({ key: level.key, value: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              applyTpEdit(level, item);
            } else if (event.key === 'Escape') {
              event.stopPropagation();
              setTpEdit(null);
            }
          }}
          onBlur={() => setTpEdit(null)}
          className="h-full w-20 min-w-0 rounded-none border-0 border-l border-border bg-transparent px-1.5 font-mono text-[10px] text-foreground shadow-none outline-none [appearance:textfield] focus:bg-secondary/40 [&::-webkit-inner-spin-button]:appearance-none"
        />
      )}
      {level.field === 'takeProfit' && item && !tpEdit && (
        <ControlButton
          type="button"
          disabled={!ready || committing}
          title="Edit TP price"
          aria-label={`Edit ${mode} TP price ${level.id}`}
          className={smallButton}
          onClick={() => setTpEdit({ key: level.key, value: displayPrice(level.price) })}
        >
          <Pencil className="h-2.5 w-2.5" />
        </ControlButton>
      )}
      {level.field === 'takeProfit' && item && (
        <TPLevelSettings
          item={item}
          price={level.price}
          partialId={level.partialId}
          disabled={!ready || committing}
          live={!!execution}
          executionMode={execution?.mode}
          priceOffset={priceOffset}
          referencePrice={
            item.side === 'BUY' ? book?.quotes[symbol]?.ask : book?.quotes[symbol]?.bid
          }
          partialAllowed={!execution || execution.mode === 'paper' || !level.pending}
          onApply={(changes) => execute({ type: 'modify', id: item.id, changes })}
        />
      )}
      {item && (level.field === 'entry' || level.field === 'price') && (
        <ControlButton
          type="button"
          disabled={!ready || committing}
          aria-label={`Edit ${mode} order ${item.id}`}
          title="Edit order"
          className={smallButton}
          onClick={() => setEditItem({ item, pending: level.field === 'price' })}
        >
          <Pencil className="h-2.5 w-2.5" />
        </ControlButton>
      )}
      {(level.field === 'entry' || level.field === 'price') && item && (
        <>
          {item.stopLoss == null && (
            <ControlButton
              type="button"
              disabled={!ready || committing}
              title="Drag to place stop loss"
              aria-label={`Add ${mode} SL ${item.id}`}
              className={cn(smallButton, 'cursor-ns-resize touch-none')}
              onPointerDown={(event) => beginDrag(event, level, 'stopLoss')}
              onPointerCancel={() => finishDrag(true)}
              onLostPointerCapture={() => finishDrag(true)}
            >
              <TerminalText label={'SL'} />
            </ControlButton>
          )}
          {(!execution || !level.pending || item.takeProfit == null) && (
            <ControlButton
              type="button"
              disabled={!ready || committing}
              title="Drag to add a take profit level"
              aria-label={`Add ${mode} TP ${item.id}`}
              className={cn(smallButton, 'cursor-ns-resize touch-none')}
              onPointerDown={(event) => beginDrag(event, level, 'takeProfit')}
              onPointerCancel={() => finishDrag(true)}
              onLostPointerCapture={() => finishDrag(true)}
            >
              <TerminalText label={'TP'} />
            </ControlButton>
          )}
          {p && (
            <ControlButton
              type="button"
              disabled={!ready || committing}
              title="In profit: move SL to entry. Under water: drag a TP at entry."
              aria-label={`${mode === 'live' ? 'Live' : mode === 'paper' ? 'Paper' : 'Replay'} breakeven ${p.id}`}
              className={smallButton}
              onClick={() => breakEven(level)}
            >
              <TerminalText label={'BE'} />
            </ControlButton>
          )}
          {p && level.field === 'entry' && (
            <span className="flex h-full items-center border-l border-border">
              <PartialCloseControl
                label={`Partial close ${mode} ${p.id} on chart`}
                quantity={p.quantity}
                instrument={p.instrument}
                disabled={!ready || committing}
                onClose={(quantity) => execute({ type: 'close', id: p.id, quantity })}
              />
            </span>
          )}
          <ControlButton
            type="button"
            disabled={!ready || committing}
            title="Drag to set or move the break-even trigger"
            aria-label={`Add ${mode} BE target ${item.id}`}
            className={cn(smallButton, 'cursor-ns-resize touch-none whitespace-nowrap')}
            onPointerDown={(event) => beginDrag(event, level, 'breakEvenTrigger')}
            onPointerCancel={() => finishDrag(true)}
            onLostPointerCapture={() => finishDrag(true)}
          >
            <TerminalText label={'BE target'} />
          </ControlButton>
        </>
      )}
      <ControlButton
        type="button"
        disabled={!ready || committing}
        title={
          level.field === 'entry'
            ? 'Close position'
            : level.field === 'price'
              ? 'Cancel order'
              : 'Remove level'
        }
        aria-label={`Remove ${mode} ${level.field} ${level.id}`}
        className={smallButton}
        onClick={() =>
          act(
            level.field === 'entry'
              ? { type: 'close', id: level.id }
              : level.field === 'price'
                ? { type: 'cancel', id: level.id }
                : {
                    type: 'modify',
                    id: level.id,
                    changes: level.partialId
                      ? {
                          partialTakeProfits:
                            item?.partialTakeProfits?.filter(
                              (target) => target.id !== level.partialId,
                            ) ?? [],
                        }
                      : { [level.field]: null },
                  },
          )
        }
      >
        <X className="h-3 w-3" />
      </ControlButton>
    </div>
  );
}
