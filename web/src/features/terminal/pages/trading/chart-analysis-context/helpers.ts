import { createContext, useContext, useEffect } from 'react';
import type {
  DrawingAnalysis,
  SavedAnalysisMeta,
} from '../../../services/drawingAnalyses.ts';
import type { DrawingLine, Timeframe } from '../constants.ts';
import type { Candle } from '../../../services/schemas.ts';
export type AnalysisSaveResult = {
  meta: SavedAnalysisMeta;
  startedNew: boolean;
  changedDuringSave: boolean;
};

export interface ChartAnalysisHost {
  paneId?: string;
  tools?: {
    capture: () => {
      candles: Candle[];
      replay: boolean;
      priceOffset: number;
      visibleRange?: { from: number; to: number };
    };
    add: (drawing: DrawingLine) => void;
    update: (drawing: DrawingLine) => void;
    remove: (id: string) => void;
  };
  scope: string;
  symbol: string;
  timeframe: Timeframe;
  drawings: DrawingLine[];
  current?: { id: string; name: string; dirty: boolean };
  saving: boolean;
  canStartNew: boolean;
  draftError?: string;
  open: (analysis: DrawingAnalysis) => void;
  close: () => void;
  deleted: (id: string) => void;
  save: (options: {
    name: string;
    asNew?: boolean;
    startNew?: boolean;
  }) => Promise<AnalysisSaveResult>;
}

type ContextValue = {
  host: ChartAnalysisHost | null;
  getHosts: () => ReadonlyMap<string, ChartAnalysisHost>;
  publish: (id: string, host: ChartAnalysisHost | null, active?: boolean) => void;
  libraryRequest: number;
  openLibrary: () => void;
};

export const Context = createContext<ContextValue | null>(null);

export const useChartAnalysisContext = () => useContext(Context);

export function usePublishChartAnalysis(
  id: string,
  host: ChartAnalysisHost,
  active: boolean,
) {
  const publish = useChartAnalysisContext()?.publish;
  useEffect(() => {
    publish?.(id, host, active);
  }, [id, host, active, publish]);
  useEffect(() => () => publish?.(id, null), [id, publish]);
}
