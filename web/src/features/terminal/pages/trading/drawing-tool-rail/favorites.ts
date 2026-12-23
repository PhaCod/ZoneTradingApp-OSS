import { useCallback, useMemo } from 'react';
import {
  getChartPreferencesFromStorage,
  updateChartPreferences,
  useChartPreferences,
} from '../../../hooks/useChartPreferences.ts';
import type { DrawingTool } from '../constants.ts';
import { ALL_DRAWING_TOOLS } from '../drawingToolCatalog.ts';

const KNOWN = new Set<string>(ALL_DRAWING_TOOLS.map((meta) => meta.tool));

/** Stored list → known tools in catalog order (unknown/removed tools drop out). */
export function parseFavoriteTools(value: string | undefined): DrawingTool[] {
  const picked = new Set(
    (value ?? '')
      .split(',')
      .map((tool) => tool.trim())
      .filter((tool) => KNOWN.has(tool)),
  );

  return ALL_DRAWING_TOOLS.map((meta) => meta.tool).filter((tool) => picked.has(tool));
}

export function toggleFavoriteTool(value: string | undefined, tool: DrawingTool): string {
  const current = parseFavoriteTools(value);
  const next = current.includes(tool)
    ? current.filter((item) => item !== tool)
    : [...current, tool];

  return parseFavoriteTools(next.join(',')).join(',');
}

/** Account/global favorite drawing tools shared by every chart rail. */
export function useFavoriteDrawingTools(): {
  favorites: DrawingTool[];
  toggle: (tool: DrawingTool) => void;
} {
  const stored = useChartPreferences().drawingToolFavorites;
  const favorites = useMemo(() => parseFavoriteTools(stored), [stored]);
  const toggle = useCallback((tool: DrawingTool) => {
    // Read the latest stored list so rapid toggles never drop an earlier one.
    const latest = getChartPreferencesFromStorage().drawingToolFavorites;
    updateChartPreferences({ drawingToolFavorites: toggleFavoriteTool(latest, tool) });
  }, []);

  return { favorites, toggle };
}
