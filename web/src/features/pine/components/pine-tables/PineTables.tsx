import { useEffect, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';

import { ScrollArea, Tooltip } from '../../../../shared/ui/index.ts';
import { ControlButton } from '../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { useWatchPosition } from '../../../market-studies/components/volume-watch/useWatchPosition.ts';
import { useWatchResize } from '../../../market-studies/components/volume-watch/useWatchResize.ts';
import {
  WATCH_CORNERS,
  type WatchLimits,
} from '../../../market-studies/components/volume-watch/size.ts';
import { markerTextSize } from '../../rendering/markers.ts';
import {
  normalizeAlign,
  normalizePosition,
  pineTableGrid,
  pineTableKeys,
  visibleColor,
  type PineTableCell,
  type PineTableObject,
  type PineTablePlacement,
} from './model.ts';
import './pine-tables.css';

const LIMITS: WatchLimits = { minWidth: 40, minHeight: 20 };
const MONO = "ui-monospace, 'Cascadia Mono', Consolas, monospace";

export interface PlotInsets {
  right: number;
  bottom: number;
}

interface Props {
  tables: readonly PineTableObject[];
  placements: Record<string, PineTablePlacement>;
  /** Saves a table's placement; `null` returns it to the script's corner. */
  onPlace: (key: string, placement: PineTablePlacement | null) => void;
  title: string;
  insets: PlotInsets;
  /** Element the tables are positioned in; rendered in place when omitted. */
  host?: HTMLElement | null;
}

/**
 * Pine `table` objects as floating panels: the script's position is the
 * default corner; dragging and corner handles move and resize them freely.
 */
export function PineTables({ tables, placements, onPlace, title, insets, host }: Props) {
  const [bounds, setBounds] = useState({ width: 0, height: 0 });
  useEffect(() => {
    if (!host) {
      return;
    }
    const measure = () =>
      setBounds((previous) =>
        previous.width === host.clientWidth && previous.height === host.clientHeight
          ? previous
          : { width: host.clientWidth, height: host.clientHeight },
      );
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    measure();

    return () => observer.disconnect();
  }, [host]);
  const keys = pineTableKeys(tables);
  const panels = tables.map((table, index) => (
    <PineTable
      key={keys[index]}
      table={table}
      placement={placements[keys[index]!]}
      onPlace={(placement) => onPlace(keys[index]!, placement)}
      title={title}
      insets={insets}
      bounds={bounds}
    />
  ));

  return host ? createPortal(panels, host) : <>{panels}</>;
}

function PineTable({
  table,
  placement,
  onPlace,
  title,
  insets,
  bounds,
}: {
  table: PineTableObject;
  placement: PineTablePlacement | undefined;
  onPlace: (placement: PineTablePlacement | null) => void;
  title: string;
  insets: PlotInsets;
  bounds: { width: number; height: number };
}) {
  const { t } = useI18n();
  const { panelRef, dragging, style, onPointerDown, onKeyDown } = useWatchPosition(
    placement?.floatingPosition,
    (position) => onPlace({ floatingPosition: { ...position } }),
    placement?.floatingSize,
    LIMITS,
  );
  const { sizeStyle, resizing, onResizePointerDown, onResizeKeyDown } = useWatchResize(
    panelRef,
    placement?.floatingSize,
    (size, position) =>
      onPlace({ floatingSize: { ...size }, floatingPosition: { ...position } }),
    LIMITS,
  );
  const grid = pineTableGrid(table);
  // Like TradingView, a table no cell was ever set on draws nothing (scripts
  // create empty styled tables, e.g. a white top_center one, and never fill them).
  if (!table.cells.length || !grid.length || !grid[0]!.length) {
    return null;
  }
  const [vertical, horizontal] = normalizePosition(table.position).split('_');
  const frame = visibleColor(table.framecolor) ? Math.max(0, table.framewidth) : 0;
  const border =
    table.borderwidth > 0 && visibleColor(table.bordercolor)
      ? `${table.borderwidth}px solid ${table.bordercolor}`
      : undefined;
  const floating = 'left' in style || 'left' in sizeStyle;
  const panelStyle = {
    '--pine-table-right': `${insets.right + 6}px`,
    '--pine-table-bottom': `${insets.bottom + 6}px`,
    background: visibleColor(table.bgcolor) ? table.bgcolor : undefined,
    border: frame ? `${frame}px solid ${table.framecolor}` : undefined,
    ...style,
    ...sizeStyle,
  } as CSSProperties;
  const label = `${title} · ${t('pineTable')}`;
  const sized = placement?.floatingSize != null || resizing;
  const content = (
    <table>
      <tbody>
        {grid.map((row, r) => (
          <tr key={r}>
            {row.map((entry) => (
              <td
                key={entry.column}
                colSpan={entry.colSpan > 1 ? entry.colSpan : undefined}
                rowSpan={entry.rowSpan > 1 ? entry.rowSpan : undefined}
                style={cellStyle(entry.cell, border, bounds)}
              >
                {entry.cell?.tooltip ? (
                  <Tooltip
                    content={entry.cell.tooltip}
                    inline
                  >
                    <span>{entry.cell.text}</span>
                  </Tooltip>
                ) : (
                  entry.cell?.text
                )}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <section
      ref={panelRef}
      className="pine-table"
      data-vertical={vertical}
      data-horizontal={horizontal}
      data-floating={floating || undefined}
      data-sized={sized || undefined}
      data-dragging={dragging || undefined}
      data-resizing={resizing || undefined}
      role="group"
      tabIndex={0}
      aria-label={label}
      aria-description={t('pineTableHint')}
      style={panelStyle}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={() => onPlace(null)}
    >
      {sized ? (
        <ScrollArea
          horizontal
          className="pine-table__scroll"
          label={label}
        >
          {content}
        </ScrollArea>
      ) : (
        content
      )}
      {WATCH_CORNERS.map((corner) => (
        <ControlButton
          key={corner}
          type="button"
          className={`pine-table__resize pine-table__resize--${corner}`}
          aria-label={`${t('pineTableResize')} (${corner.toUpperCase()})`}
          onPointerDownCapture={(event) => onResizePointerDown(event, corner)}
          onKeyDown={(event) => onResizeKeyDown(event, corner)}
        />
      ))}
    </section>
  );
}

function cellStyle(
  cell: PineTableCell | null,
  border: string | undefined,
  bounds: { width: number; height: number },
): CSSProperties {
  if (!cell) {
    return { border };
  }
  const size = markerTextSize(cell.size);
  const valign = normalizeAlign(cell.valign, 'center');

  return {
    border,
    background: visibleColor(cell.bgcolor) ? cell.bgcolor : undefined,
    color: visibleColor(cell.textcolor) ? cell.textcolor : 'transparent',
    fontSize: size,
    lineHeight: `${size + 3}px`,
    fontFamily: cell.fontfamily === 'monospace' ? MONO : undefined,
    fontWeight: cell.formatting.includes('bold') ? 600 : undefined,
    fontStyle: cell.formatting.includes('italic') ? 'italic' : undefined,
    textAlign: normalizeAlign(cell.halign, 'center') as CSSProperties['textAlign'],
    verticalAlign: valign === 'center' ? 'middle' : (valign as 'top' | 'bottom'),
    // Explicit Pine sizes are percentages of the chart pane.
    minWidth: cell.width > 0 ? (cell.width * bounds.width) / 100 : undefined,
    height: cell.height > 0 ? (cell.height * bounds.height) / 100 : undefined,
  };
}
