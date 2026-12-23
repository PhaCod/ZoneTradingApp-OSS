import { useRef, type ReactNode } from 'react';

import { Button } from '../../../../shared/ui/index.ts';
import './panel-list.css';

const DOUBLE_PRESS_MS = 450;

function pressTime(): number {
  return performance.now();
}

export type PanelColumn<Row> = {
  key: string;
  label: string;
  width?: string;
  render: (row: Row) => ReactNode;
};

/** A compact selectable table (one selected row), like the launcher's lists. */
export function PanelList<Row>({
  label,
  rows,
  columns,
  rowKey,
  selected,
  onSelect,
  onOpen,
  empty,
  muted,
}: {
  label: string;
  rows: readonly Row[];
  columns: readonly PanelColumn<Row>[];
  rowKey: (row: Row) => string;
  selected: string | null;
  onSelect: (key: string) => void;
  onOpen?: (key: string) => void;
  empty?: string;
  muted?: (row: Row) => boolean;
}) {
  const lastPress = useRef({ key: '', at: 0 });
  const press = (key: string) => {
    const now = pressTime();
    const double =
      lastPress.current.key === key && now - lastPress.current.at < DOUBLE_PRESS_MS;
    lastPress.current = { key, at: double ? 0 : now };
    onSelect(key);
    if (double) {
      onOpen?.(key);
    }
  };
  const template = columns.map((column) => column.width ?? 'minmax(0, 1fr)').join(' ');

  return (
    <div
      className="panel-list"
      role="group"
      aria-label={label}
      style={{ ['--panel-list-columns' as string]: template }}
    >
      <div
        className="panel-list__head"
        aria-hidden="true"
      >
        {columns.map((column) => (
          <span key={column.key}>{column.label}</span>
        ))}
      </div>
      {rows.length === 0 && empty ? <p className="panel-list__empty">{empty}</p> : null}
      {rows.map((row) => {
        const key = rowKey(row);

        return (
          <Button
            key={key}
            variant="ghost"
            size="sm"
            className={[
              'panel-list__row',
              key === selected ? 'panel-list__row--selected' : '',
              muted?.(row) ? 'panel-list__row--muted' : '',
            ].join(' ')}
            aria-pressed={key === selected}
            onPress={() => press(key)}
          >
            {columns.map((column) => (
              <span
                key={column.key}
                className="panel-list__cell"
              >
                {column.render(row)}
              </span>
            ))}
          </Button>
        );
      })}
    </div>
  );
}
