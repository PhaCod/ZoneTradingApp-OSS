import type { LayoutDocument } from '../workspaces/types.ts';
import type { JsonObject } from '../../shared/types/json.ts';

export type ImportNotice =
  | 'legacyGlobalColors'
  | 'legacyUnknownIndicators'
  | 'legacyUnsupportedView'
  | 'legacyFallbackContext'
  | 'legacyUnsupportedDrawings'
  | 'legacyUnsupportedPlugins'
  | 'legacyUnsupportedLayout';

export interface LegacyImport {
  name: string;
  layout: LayoutDocument;
  notices: ImportNotice[];
}

export interface LegacyTemplate extends JsonObject {
  name: string;
  panels: JsonObject[];
}

export interface LegacyAnalysisMeta {
  id: string;
  name: string;
  symbol: string;
  timeframe: string;
  drawingCount: number;
}

export interface LegacyLibrary {
  templates: LegacyTemplate[];
  analyses: LegacyAnalysisMeta[];
}
