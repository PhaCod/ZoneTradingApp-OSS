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

/** Counts main price-pane pixels in the liquidity palette's green and yellow
 * bands (candles use neither yellow nor this saturated pure green). */
async function liquidityPixels(page: Page) {
  return page
    .locator('.chart-pane .tv-lightweight-charts td canvas')
    .evaluateAll((canvases) => {
      const counts = { green: 0, yellow: 0 };
      for (const element of canvases as HTMLCanvasElement[]) {
        if (element.width < 200) {
          continue;
        }
        const ctx = element.getContext('2d');
        if (!ctx) {
          continue;
        }
        const { data } = ctx.getImageData(0, 0, element.width, element.height);
        for (let i = 0; i < data.length; i += 16) {
          const [r, g, b, a] = [data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!];
          if (a < 20) {
            continue;
          }
          if (g > 70 && g > r + 40 && g > b + 25) {
            counts.green++;
          } else if (r > 110 && g > 95 && b < g - 50 && Math.abs(r - g) < 60) {
            counts.yellow++;
          }
        }
      }

      return counts;
    });
}

/** The paper fixture's quote ticks sit on one price, which gives a flat profile.
 * Serve deterministic trade-flagged levels around each fixture candle instead
 * (same formula as the fixture's candles: 2600 + sin(t / 900 / 15) * 20 ± 4). */
async function serveDeterministicFootprint(page: Page) {
  const api = (url: URL) =>
    url.pathname.startsWith('/api/') && url.pathname.includes('/footprint/');
  await page.route(api, async (route) => {
    const url = new URL(route.request().url());
    const from = Number(url.searchParams.get('from'));
    const to = Number(url.searchParams.get('to'));
    const time = Math.floor(from / 1000);
    const value = 2600 + Math.sin(time / 900 / 15) * 20;
    const rows = [];
    for (let i = 0; i <= 32; i++) {
      const shape = Math.exp(-((i - 16 - 6 * Math.sin(time / 3600)) ** 2) / 40);
      const total = Math.round(200 + 90000 * shape);
      const buy = Math.round(total * (0.5 + 0.35 * Math.sin(i * 0.9 + time / 900)));
      rows.push({
        price: Math.round((value - 4 + i * 0.25) * 100) / 100,
        buy,
        sell: total - buy,
        neutral: 0,
      });
    }
    await route.fulfill({
      json: {
        from,
        to,
        step: Number(url.searchParams.get('step')),
        source: 'trades',
        count: rows.length,
        rows,
      },
    });
  });
}

async function openFootprint(page: Page) {
  await page.getByRole('button', { name: 'Chart type: Candles', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Footprint', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Footprint data status' })).toHaveText(
    '',
    { timeout: 30000 },
  );
}

/** Wheel-zooms out until the Footprint ladder reaches window view. */
async function zoomToWindowView(page: Page) {
  const pane = page.locator('.chart-pane').first();
  const box = (await pane.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.45);
  const status = page.getByRole('status', { name: 'Footprint data status' });
  for (let i = 0; i < 30; i++) {
    if ((await status.textContent()) === 'Hover candles for footprint') {
      break;
    }
    await page.mouse.wheel(0, 240);
    await page.waitForTimeout(60);
  }
  await expect(status).toHaveText('Hover candles for footprint');

  return box;
}

async function hoverCandle(page: Page, x: number, y: number) {
  await page.mouse.move(x - 3, y);
  await page.mouse.move(x, y);
  const panel = page.getByTestId('footprint-window');
  await expect(panel).toBeVisible();
  await expect(panel.getByText(/^[+-]?\d+(\.\d+)?k?$/).first()).toBeVisible({
    timeout: 15000,
  });
  // Updates are coalesced per frame: wait until the panel sits beside the
  // hovered candle instead of reading the previous hover's position.
  await expect
    .poll(async () => {
      const frame = (await panel.boundingBox())!;

      return frame.x > x || frame.x + frame.width < x;
    })
    .toBe(true);

  return panel;
}

test('footprint window view and recorded liquidity heatmap', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await serveDeterministicFootprint(page);
  await ready(page);
  const before = await liquidityPixels(page);
  await openFootprint(page);

  // Liquidity is on by default: recorded fixture depth draws behind the candles.
  await expect
    .poll(async () => (await liquidityPixels(page)).green - before.green, {
      timeout: 15000,
    })
    .toBeGreaterThan(300);
  expect((await liquidityPixels(page)).yellow).toBeGreaterThan(before.yellow);

  const box = await zoomToWindowView(page);
  const x = box.x + box.width * 0.45;
  const y = box.y + box.height * 0.45;
  const panel = await hoverCandle(page, x, y);
  const columns = await panel.locator('tbody tr').first().locator('td').count();
  expect(columns).toBeGreaterThanOrEqual(7);
  expect(await panel.locator('tbody tr').count()).toBeGreaterThanOrEqual(7);
  await expect(panel.locator('thead th').first()).toHaveText(/^\d{1,2}:\d{2} \d+\.\d+/);
  await expect(panel.locator('.footprint-window__badge').first()).toBeVisible();
  // The panel never covers the hovered candle.
  const frame = (await panel.boundingBox())!;
  expect(frame.x > x || frame.x + frame.width < x).toBe(true);
  expect(frame.x).toBeGreaterThanOrEqual(box.x);
  expect(frame.x + frame.width).toBeLessThanOrEqual(box.x + box.width);
  await page.screenshot({ path: '.cache/footprint-window-dark.png' });

  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await page.mouse.move(box.x + box.width * 0.3, y);
  await expect(panel).toBeVisible();
  await page.mouse.move(box.x + box.width / 2, box.y - 40);
  await expect(panel).toBeHidden();

  await page.emulateMedia({ colorScheme: 'light' });
  await hoverCandle(page, x, y);
  await page.screenshot({ path: '.cache/footprint-window-light.png' });

  await page.getByRole('button', { name: 'Open chart settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Chart settings', exact: true });
  const section = settings.getByRole('region', { name: 'Footprint', exact: true });
  await section.scrollIntoViewIfNeeded();
  await expect(
    section.getByText('Liquidity heatmap (recorded order book)').first(),
  ).toBeVisible();
  await expect(section.getByText(/kept for 7 days/)).toBeVisible();
  await expect(
    section.getByText('Traded volume heatmap', { exact: true }).first(),
  ).toBeVisible();
  await section.screenshot({ path: '.cache/footprint-settings-light.png' });
  await settings
    .getByRole('button', { name: 'Close chart settings', exact: true })
    .click();
  expect(errors).toEqual([]);
});

test('footprint window view on a phone', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await serveDeterministicFootprint(page);
  await ready(page);
  await openFootprint(page);
  const box = await zoomToWindowView(page);
  const x = box.x + box.width * 0.3;
  const y = box.y + box.height * 0.45;
  const panel = await hoverCandle(page, x, y);
  // The neighbour count and width settle once the hovered columns load.
  await expect
    .poll(async () => {
      const settled = (await panel.boundingBox())!;

      return settled.x + settled.width <= box.x + box.width;
    })
    .toBe(true);
  const frame = (await panel.boundingBox())!;
  expect(frame.x).toBeGreaterThanOrEqual(box.x);
  expect(frame.x + frame.width).toBeLessThanOrEqual(box.x + box.width);
  expect(frame.x > x || frame.x + frame.width < x).toBe(true);
  await page.screenshot({ path: '.cache/footprint-window-phone-dark.png' });
  // The rightmost candle (phones keep empty space right of it): the panel still
  // sits beside the candle and inside the plot.
  let edgeX = 0;
  for (let px = box.x + box.width - 70; px > x; px -= 6) {
    await page.mouse.move(px, y);
    await page.waitForTimeout(80);
    if (await panel.isVisible()) {
      edgeX = px;
      break;
    }
  }
  expect(edgeX).toBeGreaterThan(x);
  await expect
    .poll(async () => {
      const placed = await panel.boundingBox();

      return (
        !!placed &&
        placed.x >= box.x &&
        placed.x + placed.width <= box.x + box.width &&
        (placed.x > edgeX || placed.x + placed.width < edgeX)
      );
    })
    .toBe(true);
  await page.screenshot({ path: '.cache/footprint-window-phone-flipped-dark.png' });
  await page.emulateMedia({ colorScheme: 'light' });
  await hoverCandle(page, x + 2, y);
  await page.screenshot({ path: '.cache/footprint-window-phone-light.png' });
  expect(errors).toEqual([]);
});

test('footprint rail controls line up with the drawing tools', async ({ page }) => {
  await serveDeterministicFootprint(page);
  await ready(page);
  await page
    .getByRole('button', { name: /^(Open chart settings|Mở cài đặt chart)$/ })
    .click();
  const dialog = page.getByRole('dialog', { name: /^(Chart settings|Cài đặt chart)$/ });
  await dialog.getByRole('tab', { name: /^(Drawing tools|Công cụ vẽ)$/ }).click();
  const dock = dialog.getByRole('switch', { name: 'Dock to chart', exact: true });
  if (!(await dock.isChecked())) {
    await dock.locator('xpath=ancestor::label[1]').click();
  }
  await dialog.getByRole('radio', { name: 'left', exact: true }).click();
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await openFootprint(page);
  const rows = await page
    .getByRole('button', { name: 'Footprint row ticks' })
    .boundingBox();
  const hide = await page.locator('.drawing-tool-rail__button').last().boundingBox();
  expect(rows && hide).toBeTruthy();
  // Same column and size as the rail's own buttons (vertical rail by default).
  expect(Math.abs(rows!.x + rows!.width / 2 - (hide!.x + hide!.width / 2))).toBeLessThan(
    1,
  );
  expect(Math.abs(rows!.width - hide!.width)).toBeLessThan(1);
});
