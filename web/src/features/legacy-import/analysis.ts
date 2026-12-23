import { isJsonObject } from '../../shared/types/json.ts';
import { parseTimeframeInput } from '../chart/timeframes.ts';
import { createLayout, createPane } from '../workspaces/model.ts';
import { decodeAnalysisMeta } from './decode.ts';
import { importDrawings } from './drawings.ts';
import type { ImportNotice, LegacyImport } from './types.ts';

export function importLegacyAnalysis(value: unknown): LegacyImport | null {
  const metadata = decodeAnalysisMeta(value);
  if (!metadata || !isJsonObject(value) || !Array.isArray(value.drawings)) {
    return null;
  }
  const timeframe = parseTimeframeInput(metadata.timeframe);
  if (!timeframe) {
    return null;
  }
  const pane = createPane(metadata.symbol);
  pane.timeframe = timeframe;
  pane.drawings = importDrawings(value.drawings);
  const viewport = value.viewport;
  if (
    isJsonObject(viewport) &&
    typeof viewport.start === 'number' &&
    typeof viewport.end === 'number' &&
    Number.isFinite(viewport.start) &&
    Number.isFinite(viewport.end) &&
    viewport.start < viewport.end
  ) {
    pane.viewport = { from: viewport.start, to: viewport.end };
  }
  const notices: ImportNotice[] =
    pane.drawings.length === value.drawings.length ? [] : ['legacyUnsupportedDrawings'];
  const layout = createLayout(metadata.name);
  layout.panes = [pane];
  layout.activePaneId = pane.id;
  layout.extensions = { legacyImport: { kind: 'analysis', source: value, notices } };

  return { name: metadata.name, layout, notices };
}
