import type { CSSProperties } from 'react';
import { useI18n } from '../../../../../shared/i18n/useI18n.ts';
import { footprintSigned } from '../../../lib/footprint/model.ts';
import type { FootprintWindowModel } from '../../../lib/footprint/window.ts';
import { footprintWindowMetrics } from './size.ts';
import './footprint-window-panel.css';

/** Floating footprint of the hovered candle and its neighbours (window view).
 * A real table: rows are price levels, columns are candles, so screen readers
 * can navigate it; the frame is pointer-inert so the crosshair keeps working. */
export function FootprintWindowPanel({
  model,
  left,
  top,
  title,
  formatTime,
  formatPrice,
  up,
  down,
  deltaBar,
  highlights,
  scale = 1,
}: {
  model: FootprintWindowModel;
  left: number;
  top: number;
  title: string;
  formatTime: (time: number) => string;
  formatPrice: (price: number) => string;
  up: string;
  down: string;
  deltaBar: boolean;
  highlights: boolean;
  /** windowScale / 100. */
  scale?: number;
}) {
  const metrics = footprintWindowMetrics(scale);
  const { t } = useI18n();
  const hoveredRow = model.prices.findIndex(
    (price) => model.price >= price && model.price < price + model.step,
  );
  const loading = model.columns.some((column) => !column.loaded);
  const empty =
    !loading && model.columns.every((column) => column.cells.every((cell) => !cell));
  const style = {
    left,
    top,
    '--footprint-window-column': `${metrics.column}px`,
    '--footprint-window-row': `${metrics.row}px`,
    '--footprint-window-header': `${metrics.header}px`,
    '--footprint-window-scale': metrics.scale,
    '--footprint-window-price': `${metrics.price}px`,
  } as CSSProperties;
  const barRows = model.columns.map((column) => {
    if (!column.range) {
      return { first: -1, last: -1, filledFrom: 0, filledTo: -1 };
    }
    const [first, last] = column.range;
    const filled = Math.max(1, Math.round((last - first + 1) * column.share));

    return column.delta >= 0
      ? { first, last, filledFrom: last - filled + 1, filledTo: last }
      : { first, last, filledFrom: first, filledTo: first + filled - 1 };
  });

  return (
    <div
      className="zt-popup footprint-window"
      style={style}
      role="region"
      aria-label={title}
      data-testid="footprint-window"
    >
      <table
        className="footprint-window__table"
        style={{ width: metrics.price + model.columns.length * metrics.column }}
      >
        <caption className="sr-only">{title}</caption>
        <colgroup>
          <col style={{ width: metrics.price }} />
          {model.columns.map((column) => (
            <col
              key={column.time}
              style={{ width: metrics.column }}
            />
          ))}
        </colgroup>
        <thead>
          <tr>
            <th
              className="footprint-window__header"
              colSpan={model.columns.length + 1}
              scope="colgroup"
            >
              {formatTime(model.time)} {formatPrice(model.price)}
              {(loading || empty) && (
                <span className="footprint-window__header-meta">
                  {t(
                    loading ? 'studyFootprintWindowLoading' : 'studyFootprintWindowEmpty',
                  )}
                </span>
              )}
            </th>
          </tr>
          <tr className="sr-only">
            <th scope="col">{t('studyFootprintWindowPrice')}</th>
            {model.columns.map((column) => (
              <th
                key={column.time}
                scope="col"
              >
                {formatTime(column.time)} Δ {footprintSigned(column.delta)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {model.prices.map((price, row) => (
            <tr key={price}>
              <th
                scope="row"
                className="footprint-window__price"
                data-hovered-row={row === hoveredRow || undefined}
              >
                {formatPrice(price)}
              </th>
              {model.columns.map((column, index) => {
                const cell = column.cells[row];
                const bar = barRows[index]!;
                const range =
                  deltaBar && row >= bar.first && row <= bar.last
                    ? row >= bar.filledFrom && row <= bar.filledTo
                      ? 'filled'
                      : 'range'
                    : undefined;
                const color = cell
                  ? cell.delta > 0
                    ? up
                    : cell.delta < 0
                      ? down
                      : undefined
                  : undefined;
                const badge = highlights && cell && (cell.poc || cell.maxDelta);

                return (
                  <td
                    key={column.time}
                    className="footprint-window__cell"
                    data-hovered-column={column.hovered || undefined}
                    data-hovered-row={row === hoveredRow || undefined}
                    data-imbalance={cell?.imbalance ?? undefined}
                    data-range={range}
                    data-candle={column.candle[row] ?? undefined}
                    style={
                      {
                        color,
                        '--footprint-window-bar': column.delta >= 0 ? up : down,
                        '--footprint-window-candle': column.rising ? up : down,
                      } as CSSProperties
                    }
                  >
                    {cell &&
                      (badge ? (
                        <span
                          className="footprint-window__badge"
                          data-poc={cell.poc || undefined}
                        >
                          {footprintSigned(cell.delta)}
                        </span>
                      ) : (
                        footprintSigned(cell.delta)
                      ))}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
