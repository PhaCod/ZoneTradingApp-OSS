import { expect, test, type Page } from '@playwright/test';

test.use({ reducedMotion: 'reduce', colorScheme: 'dark' });

async function ready(page: Page) {
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await expect(page.locator('.workspace-navigation [role="status"]')).toHaveText(
    'Saved to Core',
  );
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
}

async function draw(page: Page, group: string, tool: string, points: number[][]) {
  await page
    .locator('.drawing-toolbar')
    .getByRole('button', { name: group, exact: true })
    .click();
  await page.getByRole('menuitemradio', { name: tool, exact: true }).click();
  const chart = (await page.locator('.chart-pane canvas').first().boundingBox())!;
  for (const [fx, fy] of points) {
    const x = chart.x + chart.width * fx!;
    const y = chart.y + chart.height * fy!;
    await page.mouse.move(x, y, { steps: 4 });
    await page.mouse.click(x, y);
  }
  await page.keyboard.press('Escape');
}

const drawings = async (page: Page) =>
  (await (await page.request.get('/api/workspaces')).json())[0]?.document.layout.panes[0]
    .drawings ?? [];

test('new TradingView-style tools draw, persist and appear in the object tree', async ({
  page,
}) => {
  await ready(page);
  await draw(page, 'Channels and pitchforks', 'Pitchfork', [
    [0.2, 0.6],
    [0.35, 0.3],
    [0.45, 0.55],
  ]);
  await draw(page, 'Patterns', 'XABCD Pattern', [
    [0.5, 0.7],
    [0.56, 0.3],
    [0.62, 0.55],
    [0.68, 0.35],
    [0.74, 0.65],
  ]);
  await draw(page, 'Prediction and measurement', 'Date and Price Range', [
    [0.15, 0.2],
    [0.3, 0.35],
  ]);
  await draw(page, 'Annotation', 'Signpost', [[0.8, 0.5]]);
  await expect
    .poll(async () => (await drawings(page)).map((d: { type: string }) => d.type))
    .toEqual(['pitchfork', 'path', 'date-price-range', 'signpost']);
  await page.locator('.chart-pane').first().screenshot({
    path: '.cache/drawing-tools-extended.png',
  });

  const toggle = page
    .locator('.chart-toolbar')
    .getByRole('button', { name: 'Object tree', exact: true });
  await toggle.click();
  const tree = page.getByRole('region', { name: 'Drawing objects', exact: true });
  await expect(tree).toBeVisible();
  await expect(tree.locator('.object-tree-row')).toHaveCount(4);
  await expect(tree).toContainText('Pitchfork');
  await expect(tree).toContainText('XABCD Pattern');
  await expect(tree.locator('.object-tree-panel__header')).toHaveCSS(
    'min-height',
    '38px',
  );
  await tree.screenshot({ path: '.cache/object-tree.png' });

  // Pan far away, then jump back to a drawing from the tree.
  const chart = (await page.locator('.chart-pane canvas').first().boundingBox())!;
  await page.mouse.move(chart.x + chart.width * 0.3, chart.y + chart.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(chart.x + chart.width * 0.98, chart.y + chart.height * 0.5, {
    steps: 10,
  });
  await page.mouse.up();
  const axisBefore = await page.locator('.chart-pane').first().screenshot();
  await tree.getByRole('button', { name: /^Select drawing: Pitchfork/ }).click();
  await expect(
    page.getByRole('toolbar', { name: 'Drawing quick settings', exact: true }),
  ).toBeVisible();
  await expect
    .poll(async () =>
      Buffer.compare(await page.locator('.chart-pane').first().screenshot(), axisBefore),
    )
    .not.toBe(0);

  await toggle.click();
  await expect(tree).toHaveCount(0);
});

test('the navbar object tree follows the active chart in a multi-chart layout', async ({
  page,
}) => {
  await ready(page);
  await page.getByRole('button', { name: 'Chart layout', exact: true }).click();
  await page
    .getByRole('button', { name: 'Two charts side by side', exact: true })
    .click();
  const panes = page.locator('section[data-active]');
  await expect(panes).toHaveCount(2);
  await page
    .locator('.chart-toolbar')
    .getByRole('button', { name: 'Object tree', exact: true })
    .click();
  const trees = page.getByRole('region', { name: 'Drawing objects', exact: true });
  await expect(trees).toHaveCount(1);
  const activeIndex = (await panes.nth(0).getAttribute('data-active')) === 'true' ? 0 : 1;
  await expect(panes.nth(activeIndex).locator('.object-tree-panel')).toHaveCount(1);
  const other = 1 - activeIndex;
  await panes.nth(other).focus();
  await expect(panes.nth(other)).toHaveAttribute('data-active', 'true');
  await expect(trees).toHaveCount(1);
  await expect(panes.nth(other).locator('.object-tree-panel')).toHaveCount(1);
});

async function pick(page: Page, group: string, tool: string) {
  await page
    .locator('.drawing-toolbar')
    .getByRole('button', { name: group, exact: true })
    .click();
  await page.getByRole('menuitemradio', { name: tool, exact: true }).click();

  return (await page.locator('.chart-pane canvas').first().boundingBox())!;
}

test('freehand, polyline, forecasting, volume and spiral tools draw and persist', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await ready(page);
  const at = (
    box: { x: number; y: number; width: number; height: number },
    fx: number,
    fy: number,
  ) => ({
    x: box.x + box.width * fx,
    y: box.y + box.height * fy,
  });

  for (const [tool, y] of [
    ['Brush', 0.2],
    ['Highlighter', 0.3],
  ] as const) {
    const box = await pick(page, 'Geometric shapes', tool);
    const start = at(box, 0.1, y);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) {
      const point = at(box, 0.1 + i * 0.015, y + Math.sin(i / 2) * 0.03);
      await page.mouse.move(point.x, point.y, { steps: 2 });
    }
    await page.mouse.up();
  }

  const polyline = await pick(page, 'Geometric shapes', 'Polyline');
  for (const [fx, fy] of [
    [0.35, 0.15],
    [0.45, 0.1],
    [0.5, 0.25],
  ]) {
    const point = at(polyline, fx!, fy!);
    await page.mouse.click(point.x, point.y);
  }
  const closing = at(polyline, 0.4, 0.3);
  await page.mouse.dblclick(closing.x, closing.y);

  await draw(page, 'Prediction and measurement', 'Anchored VWAP', [[0.3, 0.5]]);
  await draw(page, 'Prediction and measurement', 'Fixed Range Volume Profile', [
    [0.55, 0.5],
    [0.75, 0.6],
  ]);
  await draw(page, 'Prediction and measurement', 'Forecast', [
    [0.6, 0.75],
    [0.7, 0.65],
  ]);
  await draw(page, 'Prediction and measurement', 'Bars Pattern', [
    [0.2, 0.7],
    [0.3, 0.7],
    [0.82, 0.55],
  ]);
  await draw(page, 'Fibonacci and Gann tools', 'Fib Spiral', [
    [0.15, 0.85],
    [0.2, 0.8],
  ]);
  await draw(page, 'Channels and pitchforks', 'Inside Pitchfork', [
    [0.62, 0.3],
    [0.7, 0.2],
    [0.72, 0.35],
  ]);

  await expect
    .poll(async () =>
      (await drawings(page)).map(
        (d: { type: string; pathKind?: string; pathPoints?: unknown[] }) =>
          d.pathKind ?? d.type,
      ),
    )
    .toEqual([
      'brush',
      'highlighter',
      'polyline',
      'anchored-vwap',
      'fixed-range-volume-profile',
      'forecast',
      'bars-pattern',
      'fib-spiral',
      'inside-pitchfork',
    ]);
  const saved = await drawings(page);
  expect(saved[0].pathPoints.length).toBeGreaterThan(6);
  expect(saved[2].pathPoints).toHaveLength(4);
  await page.locator('.chart-pane').first().screenshot({
    path: '.cache/drawing-tools-remaining.png',
  });
  expect(errors).toEqual([]);
});

test('the floating toolbar keeps favorites inline and folds the rest into one menu', async ({
  page,
}) => {
  await ready(page);
  await page.getByRole('button', { name: 'Open chart settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Chart settings', exact: true });
  await dialog.getByRole('tab', { name: 'Drawing tools', exact: true }).click();
  const dock = dialog.getByRole('switch', { name: 'Dock to chart', exact: true });
  await dock.locator('xpath=ancestor::label[1]').click();
  await expect(dock).not.toBeChecked();
  await expect(
    dialog.getByRole('switch', { name: 'Group tools into dropdowns', exact: true }),
  ).toBeDisabled();
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();

  const rail = page.getByRole('toolbar', { name: 'Drawing toolbar', exact: true });
  await expect(rail).toHaveAttribute('data-docked', 'false');
  await expect(rail.locator('[aria-haspopup="menu"]')).toHaveCount(1);
  const all = rail.getByRole('button', { name: 'All drawing tools', exact: true });
  await all.click();
  const menu = page.getByRole('dialog', { name: 'All drawing tools', exact: true });
  await menu
    .getByRole('menuitemcheckbox', { name: 'Favorite: Brush', exact: true })
    .click();
  await menu
    .getByRole('menuitemcheckbox', { name: 'Favorite: Fixed Range Volume Profile' })
    .click();
  await page.screenshot({ path: '.cache/toolbar-favorites-menu.png' });
  await page.keyboard.press('Escape');

  const favorites = rail.getByRole('group', { name: 'Favorites', exact: true });
  await expect(favorites.getByRole('button')).toHaveCount(2);
  await favorites.getByRole('button', { name: 'Brush', exact: true }).click();
  await expect(
    favorites.getByRole('button', { name: 'Brush', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await rail.screenshot({ path: '.cache/toolbar-favorites-rail.png' });

  await page.reload();
  await expect(
    rail.getByRole('group', { name: 'Favorites', exact: true }).getByRole('button'),
  ).toHaveCount(2);
});
