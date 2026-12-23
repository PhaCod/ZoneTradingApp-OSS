import type { Theme } from '../../theme/theme.ts';
import { projectGridPoint } from './gridGeometry.ts';
import type { GridGeometry } from './types.ts';

/** Cache static grid lines and their radial mask; animation only composites this image. */
export function createGridBackground(
  grid: GridGeometry,
  pixelRatio: number,
  theme: Theme,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(grid.width * pixelRatio);
  canvas.height = Math.round(grid.height * pixelRatio);
  const context = canvas.getContext('2d');

  if (!context) {
    return canvas;
  }

  const columns = Math.ceil(grid.width / grid.cellSize / 2) + 1;
  const rows = Math.ceil((grid.height + grid.width * grid.slope) / grid.cellSize / 2) + 1;
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);

  if (theme === 'dark') {
    // Shade the cell faces rather than drawing bright hairlines on black.
    // The radial mask below fades this continuous surface without white stripe artifacts.
    context.fillStyle = '#38383f';
    context.fillRect(0, 0, grid.width, grid.height);
  }

  context.strokeStyle = theme === 'dark' ? '#080808' : '#64748b';
  context.lineWidth = Math.min(0.6, grid.cellSize * 0.12);
  context.beginPath();

  for (let column = -columns; column <= columns; column++) {
    const x = (column - 0.5) * grid.cellSize;
    const start = projectGridPoint(grid, x, -rows * grid.cellSize);
    const end = projectGridPoint(grid, x, rows * grid.cellSize);
    context.moveTo(start.x, start.y);
    context.lineTo(end.x, end.y);
  }

  for (let row = -rows; row <= rows; row++) {
    const y = (row - 0.5) * grid.cellSize;
    const start = projectGridPoint(grid, -columns * grid.cellSize, y);
    const end = projectGridPoint(grid, columns * grid.cellSize, y);
    context.moveTo(start.x, start.y);
    context.lineTo(end.x, end.y);
  }

  context.stroke();

  // Apply the falloff in screen coordinates, after projecting the grid.
  // Keep the halo circular rather than skewing it together with the cells.
  const radius = Math.max(grid.logoSize * 0.85, Math.min(grid.width, grid.height) * 0.62);
  const mask = context.createRadialGradient(
    grid.width / 2,
    grid.height / 2,
    0,
    grid.width / 2,
    grid.height / 2,
    radius,
  );
  mask.addColorStop(0, 'rgba(0, 0, 0, 0.28)');
  mask.addColorStop(0.25, 'rgba(0, 0, 0, 0.24)');
  mask.addColorStop(0.55, 'rgba(0, 0, 0, 0.12)');
  mask.addColorStop(0.8, 'rgba(0, 0, 0, 0.035)');
  mask.addColorStop(1, 'transparent');
  context.globalCompositeOperation = 'destination-in';
  context.fillStyle = mask;
  context.fillRect(0, 0, grid.width, grid.height);

  return canvas;
}
