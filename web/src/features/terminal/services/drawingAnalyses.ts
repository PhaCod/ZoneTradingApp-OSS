import { terminalStorage } from '../integration/storage.ts';
import { createUuid } from '../lib/createUuid.ts';
import type { DrawingLine, Timeframe } from '../pages/trading/constants.ts';
import { getDrawingAccountId } from './drawingSession.ts';

// Immutable named analyses travel with the workspace, including offline drafts.
// Original OpenCharts analyses are read only through the migration library.
export type AnalysisViewport = { start: number; end: number };

export type DrawingAnalysisMeta = {
  id: string;
  symbol: string;
  name: string;
  timeframe: Timeframe;
  createdAt: string;
  updatedAt?: string;
  drawingCount: number;
};

export type DrawingAnalysis = DrawingAnalysisMeta & {
  drawings: DrawingLine[];
  viewport?: AnalysisViewport | null;
};

export type SavedAnalysisMeta = DrawingAnalysisMeta & {
  status: 'workspace' | 'synced' | 'pending' | 'device' | 'deleted';
  revision: string;
};

export const ANALYSES_CHANGED_EVENT = 'opencharts:drawing-analyses-changed';

const META = 'opencharts:analysis-meta:';

const BODY = 'opencharts:analysis-body:';

type Scope = { owner: string | null; symbol: string };

const key = (scope: Scope, id: string) => JSON.stringify([scope.owner, scope.symbol, id]);

const scopeKey = (scope: Scope) => JSON.stringify([scope.owner, scope.symbol]);

const versions = new Map<string, number>();

const current = (symbol: string): Scope => ({ owner: getDrawingAccountId(), symbol });

function metadata(scope: Scope, id: string): SavedAnalysisMeta | null {
  return JSON.parse(terminalStorage.getItem(META + key(scope, id)) ?? 'null');
}

function localList(scope: Scope): SavedAnalysisMeta[] {
  const prefix = META + JSON.stringify([scope.owner, scope.symbol]).slice(0, -1) + ',';
  const result: SavedAnalysisMeta[] = [];
  for (let i = 0; i < terminalStorage.length; i++) {
    const name = terminalStorage.key(i);
    if (name?.startsWith(prefix)) {
      const item = JSON.parse(terminalStorage.getItem(name)!);
      if (item?.id) {
        result.push(item);
      }
    }
  }

  return result.sort(
    (a, b) =>
      Date.parse(b.updatedAt ?? b.createdAt) - Date.parse(a.updatedAt ?? a.createdAt) ||
      a.id.localeCompare(b.id),
  );
}

function changed(scope: Scope): void {
  const name = scopeKey(scope);
  versions.set(name, (versions.get(name) ?? 0) + 1);
  window.dispatchEvent(new CustomEvent(ANALYSES_CHANGED_EVENT, { detail: scope }));
}

function putMeta(scope: Scope, value: SavedAnalysisMeta): void {
  terminalStorage.setItem(META + key(scope, value.id), JSON.stringify(value));
  changed(scope);
}

function erase(scope: Scope, id: string): void {
  terminalStorage.removeItem(META + key(scope, id));
  terminalStorage.removeItem(BODY + key(scope, id));
  changed(scope);
}

export type DrawingAnalysisInput = {
  symbol: string;
  name: string;
  timeframe: Timeframe;
  drawings: DrawingLine[];
  viewport?: AnalysisViewport;
};

async function writeAnalysis(
  input: DrawingAnalysisInput,
  previous?: DrawingAnalysisMeta,
): Promise<SavedAnalysisMeta> {
  const scope = current(input.symbol);
  const name = input.name.trim();
  if (!name || name.length > 100) {
    throw new Error('Enter an analysis name (up to 100 characters).');
  }
  const now = new Date().toISOString();
  const saved: DrawingAnalysis = {
    ...structuredClone(input),
    name,
    id: previous?.id ?? createUuid(),
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
    drawingCount: input.drawings.length,
  };
  terminalStorage.setItem(BODY + key(scope, saved.id), JSON.stringify(saved));
  const { drawings: _drawings, viewport: _viewport, ...meta } = saved;
  const value: SavedAnalysisMeta = {
    ...meta,
    status: 'workspace',
    revision: createUuid(),
  };
  putMeta(scope, value);

  return metadata(scope, saved.id) ?? value;
}

export async function saveDrawingAnalysis(
  input: DrawingAnalysisInput,
): Promise<SavedAnalysisMeta> {
  return writeAnalysis(input);
}

export async function updateDrawingAnalysis(
  id: string,
  input: DrawingAnalysisInput,
): Promise<SavedAnalysisMeta> {
  const previous = metadata(current(input.symbol), id);
  if (!previous || previous.status === 'deleted') {
    throw new Error('This saved analysis no longer exists. Save a new copy instead.');
  }

  return writeAnalysis(input, previous);
}

export function getCachedDrawingAnalyses(symbol: string): SavedAnalysisMeta[] {
  return localList(current(symbol)).filter((item) => item.status !== 'deleted');
}
export async function listDrawingAnalyses(symbol: string) {
  return getCachedDrawingAnalyses(symbol);
}
export async function getDrawingAnalysis(
  symbol: string,
  id: string,
): Promise<DrawingAnalysis> {
  const raw = terminalStorage.getItem(BODY + key(current(symbol), id));
  if (!raw) {
    throw new Error('This saved analysis no longer exists.');
  }

  return structuredClone(JSON.parse(raw));
}
export async function deleteDrawingAnalysis(symbol: string, id: string) {
  erase(current(symbol), id);
}
export async function retryDrawingAnalyses(_symbol: string) {
  window.dispatchEvent(new Event('zonetrading:flush-terminal'));
}
export function disposeDrawingAnalyses() {
  versions.clear();
}
