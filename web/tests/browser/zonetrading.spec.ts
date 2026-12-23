import { expect, test, type Page, type Locator } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    try {
      if (!localStorage.getItem('zonetrading.locale')) {
        localStorage.setItem('zonetrading.locale', '"en"');
      }
    } catch {
      /* Tests may block storage. */
    }
  });
});
const ready = async (page: Page) => {
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await expect(page.locator('.grid-loader:not(.grid-loader--inline)')).toHaveCount(0);
};

async function choose(scope: Page | Locator, page: Page, label: string, option: string) {
  await scope
    .getByRole('button', { name: new RegExp(label) })
    .last()
    .click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

async function openSettings(page: Page) {
  const menu = page.locator('.profile-menu');
  if (!(await menu.isVisible())) {
    await page
      .locator('.chart-navbar')
      .getByRole('button', { name: 'Settings', exact: true })
      .click();
  }
  await expect(menu).toBeVisible();

  return menu;
}

test('root opens the chart frame; chart controls and internal navigation work', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await ready(page);
  await expect(page).toHaveURL(/\/chart$/);
  await expect(page.getByRole('img', { name: /XAUUSD.*bars/ })).toBeVisible();
  await page
    .locator('.chart-navbar')
    .getByRole('button', { name: 'Search symbols', exact: true })
    .click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /EURUSD/ })
    .click();
  await expect(page.getByRole('img', { name: /EURUSD.*bars/ })).toBeVisible();
  await page
    .locator('.chart-toolbar')
    .getByRole('button', { name: '1h', exact: true })
    .click();
  await page.getByRole('button', { name: 'Chart type: Candles', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Line', exact: true }).click();
  await expect(
    page.getByRole('img', { name: /EURUSD 1h chart, [1-9]\d* bars/ }),
  ).toBeVisible();
  await expect(page.locator('.app-header')).toHaveCount(0);
  await page.goto('/ui-lab');
  await ready(page);
  await expect(page).toHaveURL(/\/chart$/);
  await page.goto('/ui-lab/select?component=select');
  await ready(page);
  await expect(page).toHaveURL(/\/chart\?component=select$/);
  await expect(page.locator('.app-header')).toHaveCount(0);
  expect(errors).toEqual([]);
});
test('theme, custom presets, and Vietnamese apply to the chart and survive reload', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/chart');
  await ready(page);
  const settings = await openSettings(page);
  await choose(settings, page, 'Color mode', 'Dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await (await openSettings(page)).getByRole('button', { name: /Appearance/ }).click();
  await page.getByRole('button', { name: 'Lavender', exact: true }).click();
  await expect(page.locator('html')).toHaveCSS('--accent', '#a855f7');
  await page.keyboard.press('Escape');
  await choose(await openSettings(page), page, 'Language', 'Tiếng Việt');
  await expect(page.locator('html')).toHaveAttribute('lang', 'vi');
  await page.keyboard.press('Escape');
  await expect(page.locator('.chart-pane canvas').first()).toBeVisible();
  await page
    .locator('.chart-toolbar')
    .getByRole('button', { name: 'Bố cục chart', exact: true })
    .click();
  await expect(
    page.getByRole('button', { name: 'Một chart', exact: true }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await page
    .locator('.drawing-toolbar')
    .getByRole('button', { name: 'Đường', exact: true })
    .click();
  await expect(
    page.getByRole('menuitemradio', { name: 'Đường ngang', exact: true }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('html')).toHaveCSS('--accent', '#a855f7');
  await page.reload();
  await ready(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('html')).toHaveAttribute('lang', 'vi');
});
test('chart and settings controls share the same editable styling source, including portal theme', async ({
  page,
}) => {
  await page.goto('/chart');
  await ready(page);
  await page.addStyleTag({
    content: '.zt-select .select__trigger { border-radius: 3px !important; }',
  });
  const settings = await openSettings(page);
  await expect(settings.locator('.select__trigger').first()).toHaveCSS(
    'border-radius',
    '3px',
  );
  await choose(settings, page, 'Color mode', 'Dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await (await openSettings(page)).getByRole('button', { name: /Language/ }).click();
  await expect(page.locator('.select__popover').last()).toBeVisible();
  await expect(
    page
      .locator('.select__popover')
      .last()
      .locator('xpath=ancestor-or-self::*[@data-theme]')
      .last(),
  ).toHaveAttribute('data-theme', 'dark');
  await page.keyboard.press('Escape');
  await expect(
    page.locator('.profile-menu').getByRole('button', { name: /Language/ }),
  ).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.profile-menu')).toHaveCount(0);
  await page
    .getByRole('button', { name: 'Open chart settings', exact: true })
    .first()
    .click();
  await page
    .getByRole('dialog', { name: 'Chart settings', exact: true })
    .getByRole('tab', { name: 'Price lines', exact: true })
    .click();
  await expect(
    page
      .getByRole('dialog', { name: 'Chart settings', exact: true })
      .locator('.select__trigger')
      .first(),
  ).toHaveCSS('border-radius', '3px');
});
test('real work gates the loader; a pending resource cannot reveal the page at a partial percentage', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/branding/zonet-logo-white.svg', async (route) => {
    await blocked;
    await route.continue();
  });
  await page.goto('/chart', { waitUntil: 'domcontentloaded' });
  const loader = page.locator('.grid-loader:not(.grid-loader--inline)');
  await expect(loader).toHaveAttribute('aria-valuenow', '80');
  await expect(page.locator('.route-content')).toHaveAttribute('data-ready', 'false');
  await expect(loader.locator('span')).toHaveCount(0);
  await expect
    .poll(() =>
      loader.locator('canvas').evaluate((canvas) => {
        if (!(canvas instanceof HTMLCanvasElement)) {
          return 0;
        }
        const context = canvas.getContext('2d');
        if (!context) {
          return 0;
        }
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
        let left = canvas.width;
        let right = 0;
        for (let y = 0; y < canvas.height; y++) {
          for (let x = 0; x < canvas.width; x++) {
            const index = (y * canvas.width + x) * 4;
            if (
              pixels[index]! < 30 &&
              pixels[index + 1]! > 75 &&
              pixels[index + 1]! < 160 &&
              pixels[index + 2]! > 150 &&
              pixels[index + 3]! > 100
            ) {
              left = Math.min(left, x);
              right = Math.max(right, x);
            }
          }
        }

        return (right - left) / (canvas.width / canvas.getBoundingClientRect().width);
      }),
    )
    .toBeGreaterThan(350);
  await page.screenshot({ path: 'test-results/grid-loader-pending.png' });
  release();
  await ready(page);
  await expect(page.getByRole('img', { name: /[1-9]\d* bars/ })).toBeVisible();
});
test('mobile and both themes stay readable and fit the viewport', async ({ page }) => {
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto('/chart');
    await ready(page);
    await page.screenshot({
      path: `test-results/heroui-chart-${theme}.png`,
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    await page.screenshot({
      path: `test-results/heroui-mobile-chart-${theme}.png`,
      fullPage: true,
    });
    await page.setViewportSize({ width: 1440, height: 1000 });
  }
});
