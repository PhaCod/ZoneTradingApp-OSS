import { useEffect, useRef } from 'react';
import { makeChartCursor } from '../chartCursor.ts';
import { DRAWING_STYLES_EVENT, getStyleDefaults } from '../drawingStyles.ts';
import type { Options } from './useDrawingManagerBindings.types.ts';

export function useDrawingManagerBindings(options: Options) {
  // Preserve each effect's original triggers and the values from its render.
  const renderOptions = useRef(options);
  renderOptions.current = options;
  const {
    drawingTool,
    visibleDrawings,
    magnetMode,
    accountEquity,
    chartPrefs,
    colors,
    chartEpoch,
    stayInDrawingMode,
  } = options;
  useEffect(() => {
    const { drawingToolRef, drawingTool, drawingManagerRef } = renderOptions.current;

    drawingToolRef.current = drawingTool;
    drawingManagerRef.current?.setTool(drawingTool);
  }, [drawingTool]);

  useEffect(() => {
    const { drawingsRef, visibleDrawings, drawingManagerRef } = renderOptions.current;

    drawingsRef.current = visibleDrawings;
    drawingManagerRef.current?.setDrawings(visibleDrawings);
  }, [visibleDrawings]);

  useEffect(() => {
    const { magnetRef, magnetMode, drawingManagerRef } = renderOptions.current;

    magnetRef.current = magnetMode;
    drawingManagerRef.current?.setMagnetMode(magnetMode);
  }, [magnetMode]);

  useEffect(() => {
    const { accountEquityRef, accountEquity, drawingManagerRef } = renderOptions.current;

    accountEquityRef.current = accountEquity;
    drawingManagerRef.current?.setAccountEquity(accountEquity);
  }, [accountEquity]);

  useEffect(() => {
    const { drawingManagerRef, chartPrefs, colors } = renderOptions.current;

    drawingManagerRef.current?.setAccentColor(chartPrefs.accentColor || colors.up);
  }, [chartPrefs.accentColor, colors.up]);

  useEffect(() => {
    const { drawingManagerRef, chartPrefs, colors } = renderOptions.current;

    drawingManagerRef.current?.setCursor(
      makeChartCursor(
        chartPrefs.colorCrosshairCursor || chartPrefs.colorCrosshair || colors.crosshair,
      ),
    );
  }, [
    chartPrefs.colorCrosshairCursor,
    chartPrefs.colorCrosshair,
    colors.crosshair,
    chartEpoch,
  ]);

  useEffect(() => {
    const { styleDefaultsRef, drawingManagerRef } = renderOptions.current;

    const refresh = () => {
      styleDefaultsRef.current = getStyleDefaults();
      drawingManagerRef.current?.setStyleDefaults(styleDefaultsRef.current);
    };
    window.addEventListener(DRAWING_STYLES_EVENT, refresh);

    return () => window.removeEventListener(DRAWING_STYLES_EVENT, refresh);
  }, []);

  useEffect(() => {
    const { stayInModeRef, stayInDrawingMode, drawingManagerRef } = renderOptions.current;

    stayInModeRef.current = stayInDrawingMode;
    drawingManagerRef.current?.setStayInDrawingMode(stayInDrawingMode);
  }, [stayInDrawingMode]);

  useEffect(() => {
    const {
      onAddDrawingRef,
      onAddDrawing,
      onUpdateDrawingRef,
      onUpdateDrawing,
      onRemoveDrawingRef,
      onRemoveDrawing,
      onDrawingCompleteRef,
      onDrawingComplete,
      onDrawingToolSelectRef,
      onDrawingToolSelect,
      onUndoDrawingRef,
      onUndoDrawing,
      onRedoDrawingRef,
      onRedoDrawing,
    } = renderOptions.current;

    onAddDrawingRef.current = onAddDrawing;
    onUpdateDrawingRef.current = onUpdateDrawing;
    onRemoveDrawingRef.current = onRemoveDrawing;
    onDrawingCompleteRef.current = onDrawingComplete;
    onDrawingToolSelectRef.current = onDrawingToolSelect;
    onUndoDrawingRef.current = onUndoDrawing;
    onRedoDrawingRef.current = onRedoDrawing;
  });
}
