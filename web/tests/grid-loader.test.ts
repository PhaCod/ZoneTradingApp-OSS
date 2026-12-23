import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeLoaderColumns } from '../src/shared/ui/grid-loader/config.ts';

import {
  createGridGeometry,
  getCellBounds,
  getPointerCell,
  projectGridPoint,
} from '../src/shared/ui/grid-loader/gridGeometry.ts';
import {
  createLogoCells,
  createLogoMask,
} from '../src/shared/ui/grid-loader/logoMask.ts';

test('grid cells tile at twelve degrees and pointer hits follow their skewed interiors', () => {
  const grid = createGridGeometry(1440, 1000);
  const cell = { column: 8, row: -6 };
  const bounds = getCellBounds(grid, cell);
  const topLeft = projectGridPoint(grid, bounds.x, bounds.y);
  const topRight = projectGridPoint(grid, bounds.x + bounds.size, bounds.y);
  const rise = topRight.y - topLeft.y;

  assert.ok(rise > 0, 'a cell edge must incline, rather than remain horizontal');
  assert.ok(
    Math.abs((Math.atan2(rise, topRight.x - topLeft.x) * 180) / Math.PI - 12) < 1e-9,
  );

  for (const offset of [-0.45, 0, 0.45]) {
    const point = projectGridPoint(
      grid,
      (cell.column + offset) * grid.cellSize,
      cell.row * grid.cellSize,
    );
    assert.deepEqual(getPointerCell(grid, point.x, point.y), cell);
  }

  const neighbor = getCellBounds(grid, { column: cell.column + 1, row: cell.row });
  assert.deepEqual(projectGridPoint(grid, neighbor.x, neighbor.y), topRight);
});

test('the enlarged skewed logo fits desktop, mobile, and short inline surfaces', () => {
  for (const [width, height] of [
    [1440, 1000],
    [390, 844],
    [375, 250],
  ]) {
    const grid = createGridGeometry(width!, height!);
    assert.ok(grid.logoSize <= grid.width - 32);
    assert.ok(grid.logoSize * (1 + grid.slope) <= grid.height - 32 + 1e-9);
  }

  assert.equal(createGridGeometry(1440, 1000).logoSize, 480);
});

test('thin strokes between cell centers survive, with identical detail at every display size', () => {
  const size = 480;
  const pixels = new Uint8Array(size * size);
  pixels[20 * size + 20] = 1;
  pixels[459 * size + 459] = 1;

  // The one-pixel stripe falls between the old point-sampling positions (even x).
  for (let y = 20; y < 460; y++) {
    pixels[y * size + 241] = 1;
  }

  const mask = createLogoMask(pixels, size);
  const desktop = createGridGeometry(1440, 1000, 240);
  const preview = createGridGeometry(780, 380, 240);
  const mobile = createGridGeometry(290, 380, 240);
  const fullCells = createLogoCells(mask, desktop);
  const stripe = fullCells.filter((cell) => cell.column === 1);

  assert.ok(stripe.length >= 220, 'the continuous thin stroke must not disappear');
  assert.equal(stripe.find((cell) => cell.row === 0)?.coverage, 0.5);
  assert.deepEqual(createLogoCells(mask, preview), fullCells);
  assert.deepEqual(createLogoCells(mask, mobile), fullCells);
  assert.equal(desktop.logoSize / desktop.cellSize, 240);
  assert.equal(preview.logoSize / preview.cellSize, 240);
  assert.ok(preview.cellSize < desktop.cellSize);
});

test('loader density accepts custom counts and safely bounds code overrides', () => {
  assert.equal(normalizeLoaderColumns(undefined), 88);
  assert.equal(normalizeLoaderColumns(Number.NaN), 88);
  assert.equal(normalizeLoaderColumns(-10), 48);
  assert.equal(normalizeLoaderColumns(9999), 480);
  assert.equal(normalizeLoaderColumns(137.6), 138);

  for (const columns of [48, 97, 160, 240, 480]) {
    const full = createGridGeometry(1440, 1000, columns);
    const preview = createGridGeometry(290, 380, columns);
    assert.equal(full.columns, columns);
    assert.equal(preview.columns, columns);
    assert.ok(Math.abs(full.logoSize / full.cellSize - columns) < 1e-9);
    assert.ok(Math.abs(preview.logoSize / preview.cellSize - columns) < 1e-9);
  }
});
