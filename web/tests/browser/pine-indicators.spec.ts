import { expect, test, type Page } from '@playwright/test';

test.use({ reducedMotion: 'reduce', colorScheme: 'dark' });

async function ready(page: Page) {
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
}

async function editor(page: Page) {
  await page
    .locator('.chart-toolbar')
    .getByRole('button', { name: 'Pine editor', exact: true })
    .click();

  return page.getByRole('dialog', { name: 'Pine editor', exact: true });
}

const source = `//@version=6
indicator("Saved Pine", overlay=true)
period = input.int(7, "Period", minval=1, maxval=100)
plot(ta.sma(close, period), "Mean", color=#ff9900, linewidth=2)
if barstate.islast
    label.new(bar_index, close, "Pine works", style=label.style_none, textcolor=chart.fg_color)
    var table board = table.new(position.top_right, 1, 1)
    table.cell(board, 0, 0, "Pine table", text_color=chart.fg_color, bgcolor=chart.bg_color)`;

test('Pine compiles in a worker, saves through Core and keeps per-pane identity after reload', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await ready(page);
  const dialog = await editor(page);
  await dialog.getByRole('textbox', { name: 'Pine Script source' }).fill(source);
  await dialog.getByRole('button', { name: 'Check script', exact: true }).click();
  await expect(dialog.getByText(/Compiled successfully/)).toBeVisible();
  await dialog.screenshot({ path: '.cache/pine-editor-dark.png' });
  await dialog.getByRole('button', { name: 'Apply to chart', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.workspace-navigation [role="status"]')).toHaveText(
    'Saved to Core',
  );
  const before = await (await page.request.get('/api/workspaces')).json();
  const indicator = before[0].document.layout.panes[0].indicators.find(
    (item: { definitionId: string }) => item.definitionId === 'pine.script',
  );
  expect(indicator.extensions.pine.source).toBe(source);
  expect(indicator.inputs['int:Period:0']).toBe(7);
  await expect(page.locator('[data-pine-status="ready"]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Indicators', exact: true }).click();
  await page
    .getByRole('button', { name: 'Indicator settings: Saved Pine', exact: true })
    .click();
  const settings = page.getByRole('dialog', { name: 'Saved Pine', exact: true });
  const period = settings.getByRole('textbox', { name: 'Period', exact: true });
  await period.fill('11');
  await period.press('Tab');
  await settings.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.locator('.workspace-navigation [role="status"]')).toHaveText(
    'Saved to Core',
  );
  await expect(page.locator('.app-notifications .zt-alert')).toHaveCount(0);
  await page.screenshot({ path: '.cache/pine-chart-dark.png' });
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  const after = await (await page.request.get('/api/workspaces')).json();
  expect(
    after[0].document.layout.panes[0].indicators.find(
      (item: { id: string }) => item.id === indicator.id,
    ),
  ).toMatchObject({ inputs: { 'int:Period:0': 11 }, extensions: { pine: { source } } });
  await page
    .locator('.chart-toolbar')
    .getByRole('button', { name: /Chart layout/ })
    .click();
  await page
    .getByRole('button', { name: 'Two charts side by side', exact: true })
    .click();
  expect(errors).toEqual([]);
  await expect(page.locator('.chart-pane')).toHaveCount(2);
  await expect(page.locator('[data-pine-status="ready"]')).toHaveCount(1);
  await expect(page.locator('.app-notifications .zt-alert')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('native Pine source creates an independent copy and invalid source leaves the workspace unchanged', async ({
  page,
}) => {
  await ready(page);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.getByRole('button', { name: 'Indicators', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search indicators', exact: true }).fill('EMA');
  await page.getByRole('button', { name: 'Pine source: EMA', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Pine editor', exact: true });
  const code = dialog.getByRole('textbox', { name: 'Pine Script source' });
  await expect(code).toContainText('indicator("EMA"');
  await code.fill('//@version=6\nindicator("Broken")\nplot(unknownValue)');
  await dialog.getByRole('button', { name: 'Check script', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('unknownValue');
  await expect(
    dialog.getByRole('button', { name: 'Add as Pine copy', exact: true }),
  ).toBeDisabled();
  const upload = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Open .pine', exact: true }).click();
  await (
    await upload
  ).setFiles({
    name: 'rsi.pine',
    mimeType: 'text/plain',
    buffer: Buffer.from(
      '//@version=6\nindicator("Pine RSI", overlay=false)\nplot(ta.rsi(close, 14), "RSI", color=#a855f7)',
    ),
  });
  await expect(code).toContainText(/indicator\("Pine RSI"/);
  await dialog.getByRole('button', { name: 'Check script', exact: true }).click();
  await expect(dialog.getByText(/Compiled successfully/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Add as Pine copy', exact: true }).click();
  await expect(
    page.locator('.pine-pane').getByRole('img', { name: 'Pine RSI', exact: true }),
  ).toBeVisible();
  await expect(page.locator('.app-notifications .zt-alert')).toHaveCount(0);
  await page.screenshot({ path: '.cache/pine-oscillator.png' });
});

test('existing native indicator IDs use Pine without changing saved inputs or styles', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await ready(page);
  await page.getByRole('button', { name: 'Indicators', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search indicators', exact: true }).fill('EMA');
  await page.getByRole('button', { name: 'EMA', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Search indicators', exact: true })
    .press('Escape');
  await expect(page.locator('[data-pine-status="ready"]')).toHaveCount(1);
  await expect(page.locator('.workspace-navigation [role="status"]')).toHaveText(
    'Saved to Core',
  );
  const records = await (await page.request.get('/api/workspaces')).json();
  const indicator = records[0].document.layout.panes[0].indicators[0];
  expect(indicator.definitionId).toBe('builtin.ema');
  expect(indicator.inputs).toEqual({ period: 50 });
  expect(indicator.style).toEqual({});
  expect(indicator.extensions).not.toHaveProperty('pine');
  await page.reload();
  await expect(page.locator('[data-pine-status="ready"]')).toHaveCount(1);
  await expect(page.locator('.app-notifications .zt-alert')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('Pine toolbar targets the active pane and editor stays usable on desktop and phone', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await ready(page);
  const toolbar = page.locator('.chart-toolbar');
  const pine = toolbar.getByRole('button', { name: 'Pine editor', exact: true });
  const indicators = toolbar.getByRole('button', { name: 'Indicators', exact: true });
  const pineBounds = (await pine.boundingBox())!;
  const indicatorBounds = (await indicators.boundingBox())!;
  expect(pineBounds.height).toBe(indicatorBounds.height);
  const layoutBounds = (await toolbar
    .getByRole('button', { name: /Chart layout/ })
    .boundingBox())!;
  const aiBounds = (await toolbar
    .getByRole('button', { name: 'Zone AI', exact: true })
    .boundingBox())!;
  const fullscreenBounds = (await toolbar
    .getByRole('button', { name: 'Enter fullscreen', exact: true })
    .boundingBox())!;
  expect(pineBounds.x).toBeGreaterThan(layoutBounds.x);
  expect(pineBounds.x - layoutBounds.x - layoutBounds.width).toBeLessThan(12);
  expect(aiBounds.x).toBeGreaterThan(pineBounds.x);
  expect(fullscreenBounds.x).toBeGreaterThan(aiBounds.x);
  await toolbar.getByRole('button', { name: /Chart layout/ }).click();
  await page
    .getByRole('button', { name: 'Two charts side by side', exact: true })
    .click();
  const panes = page.locator('section[data-active]');
  await expect(panes).toHaveCount(2);
  await panes.nth(1).focus();
  await expect(panes.nth(1)).toHaveAttribute('data-active', 'true');
  const dialog = await editor(page);
  const code = dialog.getByRole('textbox', { name: 'Pine Script source' });
  await expect(code).toHaveCSS('font-family', /Consolas|monospace/);
  await expect(code).toHaveCSS('line-height', '20px');
  await expect(dialog.locator('.pine-editor__context')).toContainText('XAUUSD');
  await code.fill(
    '//@version=6\nindicator("Second pane")\n' +
      '// padding\n'.repeat(90) +
      'plot(missing)',
  );
  await dialog.getByRole('button', { name: 'Check script', exact: true }).click();
  const error = dialog.getByRole('button', { name: /Line 93:.*missing/ });
  await expect(error).toBeVisible();
  await error.click();
  await expect(code).toBeFocused();
  expect(
    await dialog.locator('.cm-scroller').evaluate((element) => element.scrollTop),
  ).toBeGreaterThan(500);
  await expect(dialog.locator('.cm-lint-marker-error')).toBeVisible();
  expect(await dialog.locator('.cm-lineNumbers .cm-gutterElement').count()).toBeLessThan(
    120,
  );
  await expect(dialog.locator('.pine-editor__position')).toContainText('Line 93');
  await code.press('Tab');
  await expect(code).toContainText('    plot(missing)');
  await expect(
    dialog.getByRole('button', { name: 'Apply to chart', exact: true }),
  ).toBeDisabled();
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    await dialog.screenshot({ path: `.cache/pine-editor-polished-${colorScheme}.png` });
  }
  await page.setViewportSize({ width: 390, height: 500 });
  const bounds = (await dialog.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(500);
  expect(
    // Half-pixel borders can round the integer scroll/client dimensions differently.
    await dialog.evaluate((element) => element.scrollWidth - element.clientWidth <= 1),
  ).toBe(true);
  expect((await code.boundingBox())!.height).toBeGreaterThan(150);
  await dialog.screenshot({ path: '.cache/pine-editor-polished-phone.png' });
  await code.fill('//@version=6\nindicator("Second pane", overlay=true)\nplot(close)');
  await code.press('Control+Enter');
  await expect(dialog.getByText('Compiled successfully')).toBeVisible();
  await code.press('Control+Enter');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.workspace-navigation [role="status"]')).toHaveText(
    'Saved to Core',
  );
  const workspaces = await (await page.request.get('/api/workspaces')).json();
  const layout = workspaces[0].document.layout;
  expect(layout.panes[0].indicators).toEqual([]);
  expect(layout.panes[1].indicators).toEqual([
    expect.objectContaining({
      definitionId: 'pine.script',
      extensions: expect.objectContaining({
        pine: expect.objectContaining({ title: 'Second pane' }),
      }),
    }),
  ]);
  expect(errors).toEqual([]);
});

test('Pine behaves like a code editor with syntax, completion, history, indentation and scoped find', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await ready(page);
  const dialog = await editor(page);
  const code = dialog.getByRole('textbox', { name: 'Pine Script source' });
  await code.fill(
    '//@version=6\nindicator("Editing", overlay=true)\nplot(ta.ema(close, 20), color=#006fee)',
  );
  await expect(code.locator('.pine-token-comment')).toContainText('//@version=6');
  await expect(code.locator('.pine-token-string')).toContainText('"Editing"');
  await expect(
    code.locator('.pine-token-function').filter({ hasText: /^ema$/ }),
  ).toBeVisible();
  const keyword = code.locator('.pine-token-function').first();
  const dark = await keyword.evaluate((element) => getComputedStyle(element).color);
  await page.emulateMedia({ colorScheme: 'light' });
  await expect
    .poll(() => keyword.evaluate((element) => getComputedStyle(element).color))
    .not.toBe(dark);
  await page.emulateMedia({ colorScheme: 'dark' });
  await code.press('Control+End');
  await code.press('x');
  await expect(code.locator('.cm-line').last()).toContainText('x');
  await code.press('Control+z');
  await expect(code.locator('.cm-line').last()).toHaveText(
    'plot(ta.ema(close, 20), color=#006fee)',
  );
  await code.press('Control+Shift+Z');
  await expect(code.locator('.cm-line').last()).toContainText('x');
  await code.fill('//@version=6\nif close > open');
  await code.press('Control+End');
  await code.press('Enter');
  await code.pressSequentially('plot(close)');
  await code.press('Escape');
  await expect(code.locator('.cm-line').last()).toHaveText('    plot(close)');
  await code.fill('//@version=6\nplot(ta.em');
  await code.press('Control+End');
  await code.press('Control+Space');
  const completion = dialog.getByRole('option', { name: /ta.ema/ });
  await expect(completion).toBeVisible();
  await completion.click();
  await expect(code).toContainText('ta.ema');
  await code.fill('//@version=6\nindicator("Find")\nplot(close)\n// close Close');
  await code.press('Control+f');
  const find = dialog.getByRole('search', { name: 'Find in script' });
  const input = find.getByRole('textbox', { name: 'Find in script' });
  await expect(input).toBeFocused();
  await input.fill('close');
  await expect(find.getByRole('status', { name: 'Search matches' })).toContainText('/ 3');
  await expect(dialog.locator('.cm-searchMatch')).toHaveCount(3);
  await find.getByRole('button', { name: 'Match case', exact: true }).click();
  await expect(find.getByRole('status', { name: 'Search matches' })).toContainText('/ 2');
  await input.press('Enter');
  await expect(find.getByRole('status', { name: 'Search matches' })).not.toContainText(
    '0 /',
  );
  await input.press('Escape');
  await expect(find).toHaveCount(0);
  await expect(code).toBeFocused();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Expand editor', exact: true }).click();
  await expect
    .poll(async () => (await dialog.boundingBox())!.width)
    .toBeGreaterThan(1300);
  await dialog.getByRole('button', { name: 'Restore editor size', exact: true }).click();
  await expect
    .poll(async () => (await dialog.boundingBox())!.width)
    .toBeLessThanOrEqual(1040);
  await code.fill('//@version=6\nindicator("Wrapped")\n// ' + 'long comment '.repeat(40));
  await dialog.getByRole('button', { name: 'Wrap lines', exact: true }).click();
  await expect(code).toHaveClass(/cm-lineWrapping/);
  await expect
    .poll(() =>
      dialog
        .locator('.cm-scroller')
        .evaluate((element) => element.scrollWidth - element.clientWidth),
    )
    .toBeLessThanOrEqual(1);
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    await code.fill(source);
    await dialog.getByRole('button', { name: 'Check script', exact: true }).click();
    await expect(dialog.getByText('Compiled successfully')).toBeVisible();
    await dialog.screenshot({ path: `.cache/pine-code-editor-${colorScheme}.png` });
  }
  expect(errors).toEqual([]);
});

const tableSource = `//@version=6
indicator("Table panel", overlay=true)
if barstate.islast
    var table board = table.new(position.top_right, 2, 2, bgcolor=#1e222d, border_width=1, border_color=#434651)
    table.cell(board, 0, 0, "Trend", text_color=#ffffff)
    table.cell(board, 1, 0, "Up", text_color=#089981, tooltip="Above SMA")
    table.cell(board, 0, 1, "Merged row", text_color=#ffffff)
    table.merge_cells(board, 0, 1, 1, 1)`;

test('Pine tables are floating panels that move, resize and reset', async ({ page }) => {
  await ready(page);
  const dialog = await editor(page);
  await dialog.getByRole('textbox', { name: 'Pine Script source' }).fill(tableSource);
  await dialog.getByRole('button', { name: 'Check script', exact: true }).click();
  await expect(dialog.getByText(/Compiled successfully/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Apply to chart', exact: true }).click();
  await expect(dialog).toHaveCount(0);

  const panel = page.getByRole('group', { name: 'Table panel · Table', exact: true });
  await expect(panel).toBeVisible();
  await expect(panel.locator('td')).toHaveCount(3);
  await expect(panel.locator('td[colspan="2"]')).toHaveText('Merged row');
  const plot = (await page.locator('[data-chart-plot]').first().boundingBox())!;
  const start = (await panel.boundingBox())!;
  // Default corner: top right, left of the price scale.
  expect(start.y - plot.y).toBeLessThan(12);
  expect(plot.x + plot.width - (start.x + start.width)).toBeGreaterThan(40);

  const grab = { x: start.x + start.width / 2, y: start.y + start.height / 2 };
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.mouse.move(grab.x - 210, grab.y + 142, { steps: 8 });
  await page.mouse.up();
  const moved = (await panel.boundingBox())!;
  expect(Math.abs(moved.x - (start.x - 210))).toBeLessThan(4);
  expect(Math.abs(moved.y - (start.y + 142))).toBeLessThan(4);

  const corner = panel.getByRole('button', { name: 'Resize table (SE)', exact: true });
  const handle = (await corner.boundingBox())!;
  await page.mouse.move(handle.x + 4, handle.y + 4);
  await page.mouse.down();
  await page.mouse.move(handle.x + 124, handle.y + 64, { steps: 8 });
  await page.mouse.up();
  const resized = (await panel.boundingBox())!;
  expect(resized.width).toBeGreaterThan(moved.width + 100);
  expect(resized.height).toBeGreaterThan(moved.height + 50);
  await expect(page.locator('.workspace-navigation [role="status"]')).toHaveText(
    'Saved to Core',
  );
  const saved = await (await page.request.get('/api/workspaces')).json();
  const instance = saved[0].document.layout.panes[0].indicators.find(
    (item: { definitionId: string }) => item.definitionId === 'pine.script',
  );
  expect(instance.extensions.pineTables['top_right:0']).toMatchObject({
    floatingSize: { width: expect.any(Number), height: expect.any(Number) },
  });
  await page.screenshot({ path: '.cache/pine-table-panel.png' });

  await panel.dblclick();
  await expect.poll(async () => (await panel.boundingBox())!.x).toBeCloseTo(start.x, -1);
});
