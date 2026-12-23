import { Layers, ListTree, X } from 'lucide-react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { useOverlayScrollbar } from '../../../../../shared/ui/scroll-area/useOverlayScrollbar.ts';
import { PanelState } from '../../../components/panel-state/PanelState.tsx';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import type { DrawingLine } from '../constants.ts';
import { ObjectTreeRow } from '../object-tree-row/ObjectTreeRow.tsx';
import './object-tree-panel.css';

export interface ObjectTreePanelProps {
  drawings: DrawingLine[];
  priceOffset?: number;
  selectedIds: string[];
  pipDigits: number;
  currentTf: string;
  onSelect: (d: DrawingLine) => void;
  onUpdate: (d: DrawingLine) => void;
  onRemove: (id: string) => void;
  onReorder: (d: DrawingLine, dir: 'front' | 'back') => void;
  onClose: () => void;
}

/** TradingView-style object tree: every drawing on the symbol, managed per row. */
export function ObjectTreePanel({
  drawings,
  priceOffset = 0,
  selectedIds,
  pipDigits,
  currentTf,
  onSelect,
  onUpdate,
  onRemove,
  onReorder,
  onClose,
}: ObjectTreePanelProps) {
  const text = useTerminalText();
  const scrollbar = useOverlayScrollbar();

  return (
    <div
      className="object-tree-panel"
      role="region"
      aria-label={text('Drawing objects')}
    >
      <div className="object-tree-panel__header">
        <h2 className="object-tree-panel__title">
          <ListTree
            strokeWidth={1.7}
            aria-hidden="true"
          />
          {text('Object tree')}
          <small aria-label={`${drawings.length} ${text('drawings')}`}>
            {drawings.length}
          </small>
        </h2>
        <ControlButton
          type="button"
          onClick={onClose}
          aria-label={text('Close drawing objects')}
          className="object-tree-panel__close"
        >
          <X aria-hidden="true" />
        </ControlButton>
      </div>
      <div
        className="object-tree-panel__list"
        ref={scrollbar}
      >
        {drawings.length === 0 ? (
          <PanelState
            compact
            icon={Layers}
            title="No drawings yet"
            description="Draw on the chart to manage visibility, locking and stacking here."
          />
        ) : (
          [...drawings].reverse().map((d) => (
            <ObjectTreeRow
              key={d.id}
              d={d}
              priceOffset={priceOffset}
              selected={selectedIds.includes(d.id)}
              pipDigits={pipDigits}
              currentTf={currentTf}
              onSelect={onSelect}
              onUpdate={onUpdate}
              onRemove={onRemove}
              onReorder={onReorder}
            />
          ))
        )}
      </div>
    </div>
  );
}
