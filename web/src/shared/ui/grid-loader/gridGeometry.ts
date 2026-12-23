import type { GridCell, GridGeometry } from './types.ts';
import { DEFAULT_LOADER_COLUMNS, normalizeLoaderColumns } from './config.ts';

export const GRID_SKEW_DEGREES = 12;
export const GRID_SLOPE = Math.tan((GRID_SKEW_DEGREES * Math.PI) / 180);
export const LOGO_DISPLAY_SIZE = 480;

export function createGridGeometry(
  width: number,
  height: number,
  requestedColumns = DEFAULT_LOADER_COLUMNS,
): GridGeometry {
  const columns = normalizeLoaderColumns(requestedColumns);
  const logoSize = Math.max(
    0,
    Math.min(LOGO_DISPLAY_SIZE, width - 32, (height - 32) / (1 + GRID_SLOPE)),
  );

  return {
    columns,
    width,
    height,
    cellSize: (logoSize || LOGO_DISPLAY_SIZE) / columns,
    slope: GRID_SLOPE,
    logoSize,
  };
}

/** Grid coordinates are shared by the lines, logo cells, and pointer highlights. */
export function projectGridPoint(grid: GridGeometry, x: number, y: number) {
  return {
    x: grid.width / 2 + x,
    y: grid.height / 2 + y + x * grid.slope,
  };
}

export function getPointerCell(grid: GridGeometry, x: number, y: number): GridCell {
  const localX = x - grid.width / 2;
  const localY = y - grid.height / 2 - localX * grid.slope;

  return {
    column: Math.floor(localX / grid.cellSize + 0.5),
    row: Math.floor(localY / grid.cellSize + 0.5),
  };
}

export function getCellBounds(grid: GridGeometry, cell: GridCell) {
  return {
    x: (cell.column - 0.5) * grid.cellSize,
    y: (cell.row - 0.5) * grid.cellSize,
    size: grid.cellSize,
  };
}
