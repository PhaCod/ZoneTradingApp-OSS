import type { mergeChartColors } from '../constants.ts';
import type { ChartPreferences } from '../../../hooks/useChartPreferences.ts';
import type { DrawingToolsManager } from '../../../lib/chart-plugins/drawing-tools/manager.ts';
import type { DrawingLine, DrawingTool, MagnetMode } from '../constants.ts';
import type { RefObject } from 'react';

export interface Options {
  drawingToolRef: RefObject<DrawingTool>;
  drawingTool: DrawingTool;
  drawingManagerRef: RefObject<DrawingToolsManager | null>;
  drawingsRef: RefObject<DrawingLine[]>;
  visibleDrawings: DrawingLine[];
  magnetRef: RefObject<MagnetMode>;
  magnetMode: MagnetMode;
  accountEquityRef: RefObject<number>;
  accountEquity: number;
  chartPrefs: ChartPreferences;
  colors: ReturnType<typeof mergeChartColors>;
  chartEpoch: number;
  styleDefaultsRef: RefObject<
    Record<
      string,
      Partial<
        Pick<
          DrawingLine,
          | 'measure'
          | 'color'
          | 'width'
          | 'lineStyle'
          | 'showPatternLabels'
          | 'showNeckline'
          | 'fillColor'
          | 'fillOpacity'
          | 'arrowStart'
          | 'arrowEnd'
          | 'fontSize'
          | 'textColor'
          | 'textAlign'
          | 'textPosition'
          | 'textAlongLine'
          | 'textOffsetX'
          | 'textOffsetY'
          | 'fontFamily'
          | 'bold'
          | 'italic'
          | 'underline'
          | 'textBg'
          | 'textBgColor'
          | 'textBorder'
          | 'textBorderColor'
          | 'opacity'
          | 'extendFromCurrent'
          | 'extendBars'
          | 'fibLevels'
          | 'fibSettings'
          | 'positionSettings'
          | 'rectangleSettings'
          | 'profitColor'
          | 'lossColor'
          | 'positionFillOpacity'
          | 'showPositionPrices'
          | 'showPositionStats'
          | 'showPositionPriceLine'
          | 'positionPriceLineColor'
          | 'positionPriceLineStyle'
          | 'measureSettings'
          | 'noteSettings'
          | 'toolOptions'
        >
      >
    >
  >;
  stayInModeRef: RefObject<boolean>;
  stayInDrawingMode: boolean;
  onAddDrawingRef: RefObject<(drawing: DrawingLine) => void>;
  onAddDrawing: (drawing: DrawingLine) => void;
  onUpdateDrawingRef: RefObject<(drawing: DrawingLine) => void>;
  onUpdateDrawing: (drawing: DrawingLine) => void;
  onRemoveDrawingRef: RefObject<(id: string) => void>;
  onRemoveDrawing: (id: string) => void;
  onDrawingCompleteRef: RefObject<(() => void) | undefined>;
  onDrawingComplete: (() => void) | undefined;
  onDrawingToolSelectRef: RefObject<((t: DrawingTool) => void) | undefined>;
  onDrawingToolSelect: ((t: DrawingTool) => void) | undefined;
  onUndoDrawingRef: RefObject<() => void>;
  onUndoDrawing: () => void;
  onRedoDrawingRef: RefObject<() => void>;
  onRedoDrawing: () => void;
}
