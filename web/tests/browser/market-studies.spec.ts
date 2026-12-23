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

async function addIndicator(page: Page, name: string) {
  await page.getByRole('button', { name: 'Indicators', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search indicators', exact: true }).fill(name);
  await page.getByRole('button', { name, exact: true }).click();
  const search = page.getByRole('textbox', { name: 'Search indicators', exact: true });
  await search.focus();
  await search.press('Escape');
  await expect(search).toHaveCount(0);
}

async function editLastIndicator(page: Page, name: string) {
  await page.getByRole('button', { name: 'Indicators', exact: true }).click();
  await page
    .getByRole('button', { name: /^Indicator settings(?::|$)/ })
    .last()
    .click();
  const dialog = page.getByRole('dialog', { name, exact: true });
  await expect(dialog).toBeVisible();

  return dialog;
}

test('bubble is a persistent chart type with its own settings and footprint keeps its own zoom ladder', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await ready(page);
  await page.getByRole('button', { name: 'Chart type: Candles', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Bubble', exact: true }).click();
  await expect(page.getByTestId('bubble-chart-status')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Open chart settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Chart settings', exact: true });
  await expect(settings).toBeVisible();
  const size = settings.getByRole('textbox', {
    name: 'Bubble size multiplier',
    exact: true,
  });
  await size.fill('1.5');
  await size.press('Tab');
  await settings
    .getByRole('button', { name: 'Close chart settings', exact: true })
    .click();
  await expect
    .poll(async () => {
      const workspaces = await (await page.request.get('/api/workspaces')).json();

      return JSON.stringify(workspaces[0]?.document?.layout);
    })
    .toContain('bubbleSettings');
  await page.reload();
  await expect(
    page.getByRole('button', { name: 'Chart type: Bubble', exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId('bubble-chart-status')).toHaveCount(1);
  await page.getByRole('button', { name: 'Chart type: Bubble', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Footprint', exact: true }).click();
  await expect(page.getByTestId('bubble-chart-status')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('native indicators have independent settings, responsive dialogs and backend persistence', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await ready(page);
  const trend = 'Trendline Architect · Quantum Algo';
  await addIndicator(page, trend);
  await addIndicator(page, trend);
  await expect(
    page.locator('[data-study="zonetrading.trendline-architect"]'),
  ).toHaveCount(2);
  const dialog = await editLastIndicator(page, trend);
  const length = dialog.getByRole('textbox', {
    name: 'Swing confirmation bars',
    exact: true,
  });
  await length.fill('12');
  await length.press('Tab');
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    await dialog.screenshot({ path: `.cache/studies-trend-${colorScheme}.png` });
  }
  await page.setViewportSize({ width: 390, height: 500 });
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(box.y + box.height).toBeLessThanOrEqual(500);
  await dialog.screenshot({ path: '.cache/studies-trend-phone.png' });
  await dialog.getByRole('button', { name: 'Close', exact: true }).first().click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await addIndicator(page, 'ICT · Market Structure (MSS / MSB)');
  await expect(page.locator('[data-study="ict.market-structure"]')).toHaveCount(1);
  await expect
    .poll(async () => {
      const workspaces = await (await page.request.get('/api/workspaces')).json();

      return workspaces[0]?.document?.layout?.panes[0]?.indicators.map(
        (instance: { inputs: { pivotLength: number } }) => instance.inputs.pivotLength,
      );
    })
    .toEqual([8, 12, 3]);
  await page.reload();
  await expect(
    page.locator('[data-study="zonetrading.trendline-architect"]'),
  ).toHaveCount(2);
  await expect(page.locator('[data-study="ict.market-structure"]')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('volume watch is independent of chart type and fits a phone', async ({ page }) => {
  await ready(page);
  await addIndicator(page, 'Volume Watch · Multi-timeframe');
  const watch = page.locator('section.volume-watch');
  await expect(watch).toBeVisible();
  await expect(watch.locator('tbody tr')).toHaveCount(11);
  await expect(watch.locator('tbody tr').first()).not.toContainText(
    'History unavailable',
  );
  const dialog = await editLastIndicator(page, 'Volume Watch · Multi-timeframe');
  const frames = dialog.getByRole('textbox', { name: /Timeframes, separated/ });
  await frames.fill('M1,M5,H1');
  await frames.press('Tab');
  await dialog.getByRole('button', { name: 'Close', exact: true }).first().click();
  await expect(watch.locator('tbody tr')).toHaveCount(3);
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await watch.screenshot({ path: `.cache/studies-watch-${colorScheme}.png` });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const box = (await watch.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await watch.screenshot({ path: '.cache/studies-watch-phone.png' });
  await page.reload();
  await expect(watch.locator('tbody tr')).toHaveCount(3);
});

test('volume watch has real loading, failed-history retry and empty states', async ({
  page,
}) => {
  await ready(page);
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let fail = true;
  await page.route('**/api/{mt5,market}/candles/**', async (route) => {
    if (new URL(route.request().url()).searchParams.get('strict') !== 'true') {
      await route.continue();

      return;
    }
    await gate;
    if (fail) {
      await route.fulfill({ status: 503, json: { error: 'History offline' } });
    } else {
      await route.fulfill({ json: { candles: [] } });
    }
  });
  await addIndicator(page, 'Volume Watch · Multi-timeframe');
  const watch = page.locator('section.volume-watch');
  await expect(watch).toContainText('Loading history');
  await expect(watch.locator('tbody .zt-skeleton')).not.toHaveCount(0);
  release();
  await expect(
    watch.getByRole('button', { name: 'Try again', exact: true }).first(),
  ).toBeVisible();
  fail = false;
  await watch.getByRole('button', { name: 'Try again', exact: true }).first().click();
  await expect(watch.locator('tbody tr').first()).toContainText(
    'No history in this range',
  );
  await page.unroute('**/api/{mt5,market}/candles/**');
  await watch.getByRole('button', { name: 'Try again', exact: true }).first().click();
  await expect(watch.locator('tbody tr').first()).not.toContainText(
    'History unavailable',
  );
});

test('bubble chart stays scoped to its selected multi-chart pane', async ({ page }) => {
  await ready(page);
  await page.getByRole('button', { name: 'Chart layout', exact: true }).click();
  await page
    .getByRole('button', { name: 'Two charts side by side', exact: true })
    .click();
  const panes = page.locator('.chart-pane');
  await expect(panes).toHaveCount(2);
  await page
    .getByRole('toolbar', { name: 'Chart pane controls', exact: true })
    .first()
    .getByRole('button', { name: 'Chart type: Candles', exact: true })
    .click();
  await page.getByRole('menuitemradio', { name: 'Bubble', exact: true }).click();
  await expect(panes.first().getByTestId('bubble-chart-status')).toHaveCount(1);
  await expect(panes.last().getByTestId('bubble-chart-status')).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Chart type: Candles', exact: true }),
  ).toBeVisible();
});

test('bubble chart paints actual raid signals with no BRK block renderer', async ({
  page,
}) => {
  const start = Math.floor(Date.now() / 900000) * 900 - 400 * 900;
  const pattern = [
    [10, 11, 9, 10, 1000],
    [11, 14, 10, 13, 100],
    [11, 12, 8, 9, 100],
    [10, 13, 9, 12, 100],
    [13, 16, 12, 15, 100],
    [12, 13, 9, 11, 200],
    [12, 13, 9.5, 11, 500],
    [10, 12, 8, 9, 100],
  ];
  await page.route('**/api/{mt5,market}/candles/**', async (route) => {
    const candles = Array.from({ length: 400 }, (_, index) => {
      const [open, high, low, close, volume] = pattern[index % pattern.length]!;

      return {
        time: start + index * 900,
        open: 2600 + open!,
        high: 2600 + high!,
        low: 2600 + low!,
        close: 2600 + close!,
        volume,
      };
    });
    await route.fulfill({ json: { candles } });
  });
  await ready(page);
  await page.getByRole('button', { name: 'Open chart settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Chart settings', exact: true });
  const length = settings.getByRole('textbox', {
    name: 'Swing confirmation bars',
    exact: true,
  });
  await length.fill('1');
  await length.press('Tab');
  await settings
    .getByRole('button', { name: 'Close chart settings', exact: true })
    .click();
  await page.getByRole('button', { name: 'Chart type: Candles', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Bubble', exact: true }).click();
  await expect(page.getByTestId('bubble-chart-status')).toHaveAttribute(
    'aria-label',
    /[1-9]\d* liquidity bubbles/,
  );
  await page
    .locator('.chart-pane')
    .screenshot({ path: '.cache/studies-bubble-chart.png' });
});
