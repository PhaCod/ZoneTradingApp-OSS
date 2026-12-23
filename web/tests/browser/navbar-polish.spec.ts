import { expect, test, type Locator, type Page } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });

async function ready(page: Page) {
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
}

async function fits(element: Locator, width: number, height: number) {
  await expect
    .poll(async () => {
      const box = (await element.boundingBox())!;

      return (
        box.x >= 0 &&
        box.y >= 0 &&
        box.x + box.width <= width &&
        box.y + box.height <= height
      );
    })
    .toBe(true);
}

test('workspace tabs blend with the toolbar and chart controls keep consistent icon sizes', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/chart');
  await ready(page);
  const toolbar = page.getByRole('toolbar', { name: 'Chart toolbar', exact: true });
  await expect(toolbar.getByRole('button', { name: 'XAUUSD', exact: true })).toHaveCount(
    0,
  );
  await expect(
    page
      .locator('.chart-navbar')
      .getByRole('button', { name: 'Search symbols', exact: true }),
  ).toHaveCount(1);
  await expect(
    toolbar
      .getByRole('button', { name: 'Indicators', exact: true })
      .locator('.indicator-trigger__icon svg'),
  ).toBeVisible();
  const layout = (await toolbar.locator('.chart-layout-glyph').boundingBox())!;
  const chartType = (await toolbar
    .getByRole('button', { name: 'Chart type: Candles', exact: true })
    .locator('svg')
    .boundingBox())!;
  expect(Math.abs(layout.width - chartType.width)).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'New workspace', exact: true }).click();
  await ready(page);
  await expect(page.locator('.workspace-tab-shell')).toHaveCount(2);
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    const active = page.locator('.workspace-tab-shell[data-active="true"]');
    await expect
      .poll(async () =>
        active.evaluate((element) => {
          const probe = document.createElement('span');
          probe.style.background = 'var(--surface)';
          element.appendChild(probe);
          const expected = getComputedStyle(probe).backgroundColor;
          const actual = getComputedStyle(element).backgroundColor;
          probe.remove();

          return actual === expected;
        }),
      )
      .toBe(true);
    await page.screenshot({
      path: `.cache/navbar-polish-${colorScheme}.png`,
      clip: { x: 0, y: 0, width: 1440, height: 100 },
    });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await fits(page.locator('.chart-navbar'), 390, 844);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  ).toBe(true);
  expect(errors).toEqual([]);
});

test('symbol popup supports keyboard, recent symbols, empty results and short phone viewports', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/chart');
  await ready(page);
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Search symbols', exact: true });
  const search = dialog.getByRole('textbox', { name: 'Search symbols', exact: true });
  await expect(dialog).toBeVisible();
  expect((await dialog.boundingBox())!.width).toBeGreaterThanOrEqual(620);
  await expect(search).toBeFocused();
  await search.fill('eur');
  await search.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /EURUSD.*[1-9]\d* bars/,
  );
  await page.keyboard.press('Control+k');
  await expect(dialog.getByRole('button', { name: /EURUSD/ }).first()).toHaveAttribute(
    'aria-current',
    'true',
  );
  await search.fill('no-such-market');
  await expect(
    dialog.getByRole('status').filter({ hasText: 'No matching symbols' }),
  ).toBeVisible();
  await dialog.getByRole('button', { name: 'Clear symbol search', exact: true }).click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await page.evaluate(() => {
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('resize'));
  });
  await expect(dialog).toBeVisible();
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    await dialog.screenshot({ path: `.cache/symbol-popup-${colorScheme}.png` });
  }
  await page.setViewportSize({ width: 390, height: 360 });
  await fits(dialog, 390, 360);
  await expect(search).toBeVisible();
  await dialog.screenshot({ path: '.cache/symbol-popup-phone.png' });
  await search.fill('BTCUSD');
  await search.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /BTCUSD.*[1-9]\d* bars/,
  );
  expect(errors).toEqual([]);
});

test('each multi-chart pane uses an icon indicator trigger and keeps its own indicator state', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/chart');
  await ready(page);
  await page.getByRole('button', { name: 'Chart layout', exact: true }).click();
  await page
    .getByRole('button', { name: 'Two charts side by side', exact: true })
    .click();
  const triggers = page.getByRole('button', { name: 'Indicators', exact: true });
  await expect(triggers).toHaveCount(2);
  for (const button of await triggers.all()) {
    await expect(button).toHaveClass(/indicator-trigger--compact/);
    await expect(button).toHaveText('');
    await expect(button.locator('svg')).toBeVisible();
  }
  await triggers.first().click();
  await page.getByRole('button', { name: 'RSI', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(
    page.locator('.chart-pane').first().locator('.oscillator-label'),
  ).toHaveText('RSI 14');
  await expect(
    page.locator('.chart-pane').last().locator('.oscillator-label'),
  ).toHaveCount(0);
  await page.screenshot({
    path: '.cache/indicator-trigger-multi.png',
    clip: { x: 0, y: 0, width: 1440, height: 145 },
  });
  expect(errors).toEqual([]);
});
