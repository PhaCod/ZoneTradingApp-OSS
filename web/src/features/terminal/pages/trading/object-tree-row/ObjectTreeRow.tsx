import { useState } from 'react';
import {
  ArrowDownToLine,
  ArrowUpToLine,
  Eye,
  EyeOff,
  Lock,
  LockOpen,
  MoreHorizontal,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { Popover } from '../../../../../shared/ui/index.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import {
  drawingTimeframes,
  drawingVisibleOnTimeframe,
} from '../../../lib/chart-plugins/drawing-tools/drawingVisibility.ts';
import { pathPattern } from '../../../lib/chart-plugins/drawing-tools/pathPatterns.ts';
import type { DrawingIcon } from '../chart-tool-icons/ChartToolIcons.tsx';
import type { DrawingLine } from '../constants.ts';
import { drawingToolIcon, drawingToolLabel } from '../drawingToolCatalog.ts';
import './object-tree-row.css';

/** Catalog vocabulary, including stored aliases (ray/extended/measure/position side). */
function drawingKind(d: DrawingLine): { icon: DrawingIcon; label: string } {
  const pattern = d.type === 'path' ? pathPattern(d) : undefined;
  const tool =
    d.type === 'path' && (d.pathPattern || d.elliottPattern || d.pathKind)
      ? (d.pathPattern ?? d.pathKind ?? `elliott-${d.elliottPattern}`)
      : d.type === 'trendline' && d.measure
        ? 'measure'
        : d.type === 'trendline' && d.extendLeft && d.extendRight
          ? 'extended'
          : d.type === 'trendline' && d.extendRight
            ? 'ray'
            : d.type === 'position'
              ? `${d.side === 'short' ? 'short' : 'long'}-position`
              : d.type;

  return {
    icon: drawingToolIcon(tool) ?? drawingToolIcon(d.type) ?? TrendingUp,
    label: pattern?.label ?? drawingToolLabel(tool) ?? drawingToolLabel(d.type) ?? d.type,
  };
}

export function ObjectTreeRow({
  d,
  priceOffset,
  selected,
  pipDigits,
  currentTf,
  onSelect,
  onUpdate,
  onRemove,
  onReorder,
}: {
  d: DrawingLine;
  priceOffset: number;
  selected: boolean;
  pipDigits: number;
  currentTf: string;
  onSelect: (drawing: DrawingLine) => void;
  onUpdate: (drawing: DrawingLine) => void;
  onRemove: (id: string) => void;
  onReorder: (drawing: DrawingLine, direction: 'front' | 'back') => void;
}) {
  const text = useTerminalText();
  const [open, setOpen] = useState(false);
  const meta = drawingKind(d);
  const Icon = meta.icon;
  const outsideTimeframe = !drawingVisibleOnTimeframe(d, currentTf);
  const price = (d.price + priceOffset).toFixed(pipDigits);
  const actions = [
    { label: 'Bring to front', icon: ArrowUpToLine, action: () => onReorder(d, 'front') },
    { label: 'Send to back', icon: ArrowDownToLine, action: () => onReorder(d, 'back') },
    { label: 'Delete', icon: Trash2, action: () => onRemove(d.id) },
  ];

  return (
    <div
      className="object-tree-row"
      data-selected={selected}
    >
      <ControlButton
        className="object-tree-row__select"
        aria-label={`${text('Select drawing')}: ${text(meta.label)} ${price}`}
        aria-pressed={selected}
        onClick={() => onSelect(d)}
        data-muted={d.hidden || outsideTimeframe}
      >
        <span
          className="object-tree-row__swatch"
          style={{ backgroundColor: d.color }}
        />
        <Icon
          width={15}
          height={15}
          aria-hidden="true"
        />
        <span className="object-tree-row__identity">
          <span>
            {d.text?.trim() && d.type !== 'price-note' ? d.text.trim() : text(meta.label)}
          </span>
          <small>
            {price}
            {outsideTimeframe &&
              ` · ${drawingTimeframes(d)?.join(', ') || text('No timeframes')}`}
          </small>
        </span>
      </ControlButton>
      <ControlButton
        className="object-tree-row__action"
        aria-label={text(d.hidden ? 'Show' : 'Hide')}
        onClick={() => onUpdate({ ...d, hidden: !d.hidden })}
      >
        {d.hidden ? <EyeOff size={14} /> : <Eye size={14} />}
      </ControlButton>
      <ControlButton
        className="object-tree-row__action"
        aria-label={text(d.locked ? 'Unlock' : 'Lock')}
        onClick={() => onUpdate({ ...d, locked: !d.locked })}
      >
        {d.locked ? <Lock size={14} /> : <LockOpen size={14} />}
      </ControlButton>
      <Popover
        label={`${text('Drawing actions')}: ${text(meta.label)} ${price}`}
        triggerIcon={<MoreHorizontal size={14} />}
        triggerClassName="object-tree-row__action"
        headingHidden
        isOpen={open}
        onOpenChange={setOpen}
        placement="bottom end"
      >
        <div className="object-tree-row__menu">
          {actions.map(({ label, icon: ActionIcon, action }) => (
            <ControlButton
              key={label}
              className="object-tree-row__menu-action"
              data-danger={label === 'Delete'}
              onClick={() => {
                setOpen(false);
                action();
              }}
            >
              <ActionIcon size={14} />
              {text(label)}
            </ControlButton>
          ))}
        </div>
      </Popover>
    </div>
  );
}
