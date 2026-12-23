import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { IChartApi } from 'lightweight-charts';
import type { RefObject } from 'react';

import { useMt5IndicatorAccess } from '../../model/access.ts';
import { isMt5ChartSource } from '../../../market-data/source.ts';
import { useTerminalText } from '../../../terminal/i18n/useTerminalText.ts';
import { useMt5Import } from '../mt5-import-button/useMt5Import.ts';
import './mt5-drop-zone.css';

const hasFiles = (event: DragEvent) =>
  Array.from(event.dataTransfer?.types ?? []).includes('Files');

/**
 * Drop .ex5 indicators and their .set presets on an MT5 chart: each indicator
 * is uploaded to the account's MT5 library and added to this pane. Charts of
 * other data sources do not accept them.
 */
export function Mt5DropZone({
  chartRef,
  chartEpoch,
  paneId,
  symbol,
}: {
  chartRef: RefObject<IChartApi | null>;
  chartEpoch: number;
  paneId: string;
  symbol: string;
}) {
  const allowed = useMt5IndicatorAccess();
  const enabled = allowed && isMt5ChartSource(symbol);
  const { importFiles, busy } = useMt5Import(paneId, enabled);
  const text = useTerminalText();
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const [over, setOver] = useState(false);
  const run = useRef(importFiles);
  run.current = importFiles;

  useEffect(() => {
    const element = enabled
      ? (chartRef.current?.chartElement?.().closest<HTMLElement>('[data-chart-plot]') ??
        null)
      : null;
    setOver(false);
    if (!element) {
      setTarget(null);

      return;
    }
    setTarget(element);
    let depth = 0;
    const enter = (event: DragEvent) => {
      if (hasFiles(event)) {
        depth += 1;
        setOver(true);
      }
    };
    const leave = (event: DragEvent) => {
      if (hasFiles(event) && --depth <= 0) {
        depth = 0;
        setOver(false);
      }
    };
    const dragOver = (event: DragEvent) => {
      if (hasFiles(event)) {
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer!.dropEffect = 'copy';
      }
    };
    const drop = (event: DragEvent) => {
      if (!hasFiles(event)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      depth = 0;
      setOver(false);
      void run.current(Array.from(event.dataTransfer?.files ?? []));
    };
    element.addEventListener('dragenter', enter);
    element.addEventListener('dragleave', leave);
    element.addEventListener('dragover', dragOver);
    element.addEventListener('drop', drop);

    return () => {
      element.removeEventListener('dragenter', enter);
      element.removeEventListener('dragleave', leave);
      element.removeEventListener('dragover', dragOver);
      element.removeEventListener('drop', drop);
    };
  }, [enabled, chartRef, chartEpoch]);

  if (!target || (!over && !busy)) {
    return null;
  }

  return createPortal(
    <div
      className="mt5-drop-zone"
      data-testid="mt5-drop-zone"
      data-busy={busy}
    >
      <span>
        {busy
          ? text('Uploading MT5 indicator…')
          : text('Drop .ex5 / .set to add an MT5 indicator')}
      </span>
    </div>,
    target,
  );
}
