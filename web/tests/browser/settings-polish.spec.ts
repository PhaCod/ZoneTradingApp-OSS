import { expect, test, type Page } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });

async function ready(page: Page) {
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
}

async function add(page: Page, name: string) {
  await page.getByRole('button', { name: 'Indicators', exact: true }).click();
  const search = page.getByRole('textbox', { name: 'Search indicators', exact: true });
  await search.fill(name);
  await page.getByRole('button', { name, exact: true }).click();
  await search.focus();
  await search.press('Escape');
}

test('menus remove nested padding and native indicator settings share the standard frame', async ({
  page,
}) => {
  await ready(page);
  await page.getByRole('button', { name: 'Chart type: Candles', exact: true }).click();
  const menu = page.locator('.zt-menu-dialog');
  await expect(menu).toBeVisible();
  expect(await menu.evaluate((element) => getComputedStyle(element).padding)).toBe('0px');
  const item = page.getByRole('menuitemradio', { name: 'Candles', exact: true });
  const content = (await menu.boundingBox())!;
  const row = (await item.boundingBox())!;
  expect(row.x - content.x).toBeLessThanOrEqual(5);
  await item.click();
  await add(page, 'Trendline Architect · Quantum Algo');
  await page.getByRole('button', { name: 'Indicators', exact: true }).click();
  await page
    .getByRole('button', {
      name: 'Indicator settings: Trendline Architect · Quantum Algo',
      exact: true,
    })
    .click();
  const dialog = page.getByRole('dialog', {
    name: 'Trendline Architect · Quantum Algo',
    exact: true,
  });
  await expect(dialog).toHaveClass(/indicator-settings-frame/);
  await expect(dialog.getByRole('tab', { name: 'Detection', exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Done', exact: true })).toBeVisible();
  await dialog.getByRole('tab', { name: 'Lifecycle', exact: true }).click();
  await dialog.getByRole('button', { name: /Minimum breakout grade/ }).click();
  const list = page.getByRole('listbox', { name: /Minimum breakout grade/ });
  await expect(list.getByRole('option').first()).toHaveCSS('font-size', '11px');
  expect(await list.evaluate((element) => getComputedStyle(element).padding)).toBe('0px');
  expect(
    (await list.getByRole('option').first().boundingBox())!.height,
  ).toBeLessThanOrEqual(30);
  await page.getByRole('option', { name: 'A', exact: true }).click();
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    await dialog.screenshot({ path: `.cache/settings-unified-${colorScheme}.png` });
  }
  await page.setViewportSize({ width: 390, height: 500 });
  const bounds = (await dialog.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(500);
  await dialog.screenshot({ path: '.cache/settings-unified-phone.png' });
});

test('volume watch drags, moves with keys, persists and stays within the resized chart', async ({
  page,
}) => {
  await ready(page);
  await add(page, 'Volume Watch · Multi-timeframe');
  const watch = page.locator('section.volume-watch');
  const grip = watch.getByRole('group', { name: 'Move volume watch', exact: true });
  const before = (await watch.boundingBox())!;
  const handle = (await grip.boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    handle.x + handle.width / 2 + 160,
    handle.y + handle.height / 2 + 60,
    { steps: 12 },
  );
  await page.mouse.up();
  await expect
    .poll(async () => (await watch.boundingBox())!.x)
    .toBeGreaterThan(before.x + 100);
  await expect
    .poll(async () => {
      const workspaces = await (await page.request.get('/api/workspaces')).json();

      return workspaces[0]?.document?.layout?.panes[0]?.indicators[0]?.inputs
        .floatingPosition?.x;
    })
    .toBeGreaterThan(0);
  const dragged = (await watch.boundingBox())!;
  await page.reload();
  await expect
    .poll(async () => Math.abs((await watch.boundingBox())!.x - dragged.x))
    .toBeLessThanOrEqual(2);
  await grip.focus();
  await grip.press('ArrowRight');
  await expect
    .poll(async () => (await watch.boundingBox())!.x)
    .toBeGreaterThan(dragged.x + 8);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(async () => {
      const box = (await watch.boundingBox())!;

      return (
        box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 844
      );
    })
    .toBe(true);
  await watch.screenshot({ path: '.cache/watch-drag-phone.png' });
});

test('bubble volume text and new-signal toast are persistent options; open signals from other timeframes notify once', async ({
  page,
}) => {
  await ready(page);
  let phase: 'baseline' | 'new' | 'volume' = 'baseline';
  let reads = 0;
  const now = Math.floor(Date.now() / 300000) * 300;
  const pattern = [
    [10, 11, 9, 10, 1000],
    [11, 14, 10, 13, 100],
    [11, 12, 8, 9, 100],
    [10, 13, 9, 12, 100],
    [13, 16, 12, 15, 100],
    [12, 13, 9, 11, 200],
  ];
  await page.route('**/api/{mt5,market}/candles/**', async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('strict') !== 'true') {
      await route.continue();

      return;
    }
    if (params.get('timeframe') !== '5m') {
      await route.fulfill({ json: { candles: [] } });

      return;
    }
    reads++;
    const candles = pattern
      .slice(0, phase === 'baseline' ? 5 : 6)
      .map(([open, high, low, close, volume], index) => ({
        time: now - (5 - index) * 300,
        open: 2600 + open!,
        high: 2600 + high!,
        low: 2600 + low!,
        close: 2600 + close!,
        volume: index === 5 && phase === 'volume' ? 9000 : volume,
      }));
    await route.fulfill({ json: { candles } });
  });
  await page.getByRole('button', { name: 'Open chart settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Chart settings', exact: true });
  const pivot = settings.getByRole('textbox', {
    name: 'Swing confirmation bars',
    exact: true,
  });
  await pivot.fill('1');
  await pivot.press('Tab');
  for (const label of ['Show bubble volume', 'Notify new bubbles on every timeframe']) {
    await settings
      .getByRole('switch', { name: label, exact: true })
      .locator('xpath=ancestor::label[1]')
      .click();
  }
  await settings
    .getByRole('button', { name: 'Close chart settings', exact: true })
    .click();
  await page.getByRole('button', { name: 'Chart type: Candles', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Bubble', exact: true }).click();
  await expect.poll(() => reads).toBeGreaterThan(0);
  await expect(page.locator('.terminal-notice')).toHaveCount(0);
  phase = 'new';
  const notice = page.locator('.terminal-notice');
  await expect(notice).toContainText('New volume bubble', { timeout: 15000 });
  await expect(notice).toContainText('M5');
  await expect(notice).toContainText('200');
  const previous = reads;
  phase = 'volume';
  await expect.poll(() => reads).toBeGreaterThan(previous);
  await expect(notice).toContainText('200');
  await expect(notice).not.toContainText('9K');
  await expect(notice).toHaveCount(0, { timeout: 10000 });
  await expect
    .poll(async () => {
      const workspaces = await (await page.request.get('/api/workspaces')).json();

      return JSON.stringify(workspaces[0]?.document?.layout);
    })
    .toContain('showVolume');
  await page.reload();
  await page.getByRole('button', { name: 'Open chart settings', exact: true }).click();
  await expect(
    settings.getByRole('switch', { name: 'Show bubble volume', exact: true }),
  ).toBeChecked();
  await expect(
    settings.getByRole('switch', {
      name: 'Notify new bubbles on every timeframe',
      exact: true,
    }),
  ).toBeChecked();
});

test('chart settings shares compact popup chrome and all sections remain reachable on a phone', async ({
  page,
}) => {
  await ready(page);
  await page.getByRole('button', { name: 'Open chart settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Chart settings', exact: true });
  await expect(dialog).toHaveClass(/zt-popup/);
  expect((await dialog.boundingBox())!.width).toBeGreaterThanOrEqual(680);
  const reset = dialog.getByRole('button', { name: 'Reset tab', exact: true });
  const resetBounds = (await reset.boundingBox())!;
  const resetIcon = (await reset.locator('svg').boundingBox())!;
  expect(resetBounds.height).toBeLessThanOrEqual(32);
  expect(
    Math.abs(resetBounds.y + resetBounds.height / 2 - resetIcon.y - resetIcon.height / 2),
  ).toBeLessThan(2);
  await expect(dialog.locator('.chart-settings-dialog__title')).toHaveCSS(
    'font-size',
    '13px',
  );
  await expect(dialog.locator('.chart-settings-dialog__header')).toHaveCSS(
    'min-height',
    '38px',
  );
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    await dialog.screenshot({
      path: `.cache/chart-settings-polished-${colorScheme}.png`,
    });
  }
  await page.setViewportSize({ width: 390, height: 500 });
  for (const name of [
    'Chart',
    'Timeframes',
    'Canvas',
    'Price lines',
    'Crosshair',
    'Trading',
    'Drawing tools',
    'Sessions & news',
    'Time zone',
  ]) {
    await dialog.getByRole('tab', { name, exact: true }).click();
    const rail = (await dialog.getByRole('tablist').boundingBox())!;
    const icon = (await dialog
      .getByRole('tab', { name, exact: true })
      .locator('svg')
      .boundingBox())!;
    expect(icon.x).toBeGreaterThanOrEqual(rail.x);
    expect(icon.x + icon.width).toBeLessThanOrEqual(rail.x + rail.width);
    await expect(dialog.getByRole('tabpanel')).toBeVisible();
    const bounds = (await dialog.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(500);
    expect(
      await dialog.evaluate((element) => element.scrollWidth - element.clientWidth),
    ).toBeLessThanOrEqual(1);
  }
  await dialog.screenshot({ path: '.cache/chart-settings-polished-phone.png' });
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(dialog).toHaveCount(0);
});
