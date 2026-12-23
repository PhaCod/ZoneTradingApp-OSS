import type { Timeframe } from '../../shared/types/market.ts';
import type { DrawingLine } from '../chart/drawing-engine/contracts.ts';
import type { ChartLayout } from './layouts.ts';
import type { IndicatorInstance } from '../indicators/registry/types.ts';
import type { JsonObject } from '../../shared/types/json.ts';

export type ChartType =
  'candles' | 'heikin-ashi' | 'line' | 'area' | 'bars' | 'bubble' | 'footprint';
export interface ChartPaneDocument {
  id: string;
  symbol: string;
  timeframe: Timeframe;
  chartType: ChartType;
  showGrid: boolean;
  indicators: IndicatorInstance[];
  settings: { showBidLine: boolean; showAskLine: boolean; extensions?: JsonObject };
  drawings: DrawingLine[];
  drawingSets?: Record<string, DrawingLine[]>;
  viewport: { from: number; to: number } | null;
  extensions?: JsonObject;
}

export interface LayoutDocument {
  version: 1;
  id: string;
  name: string;
  arrangement: ChartLayout;
  activePaneId: string;
  panes: ChartPaneDocument[];
  extensions?: JsonObject;
}

export interface WorkspaceDocument {
  version: 2;
  name: string;
  layout: LayoutDocument;
}

export interface WorkspaceRecord {
  id: string;
  revision: number;
  updatedAt: string;
  document: WorkspaceDocument;
  dirty?: boolean;
  provisional?: boolean;
  /** Local hydration marker; never sent in the workspace API document. */
  remoteVersion?: number;
}

export interface WorkspaceCollection {
  activeId: string;
  items: WorkspaceRecord[];
  openIds: string[];
}
