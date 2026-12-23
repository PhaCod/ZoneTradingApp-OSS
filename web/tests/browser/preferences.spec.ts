import { expect, test, type Page } from '@playwright/test';
test.use({ reducedMotion: 'reduce' });

async function ready(page: Page) {
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await expect(page.locator('.grid-loader:not(.grid-loader--inline)')).toHaveCount(0);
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

async function select(page: Page, label: string, option: string) {
  const menu = await openSettings(page);
  await menu.getByRole('button', { name: new RegExp(label) }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

async function openAppearance(page: Page) {
  const menu = await openSettings(page);
  await menu.getByRole('button', { name: /Appearance/ }).click();
  await expect(page.locator('.appearance-panel')).toBeVisible();
}

test('system mode, presets, and language synchronize across tabs', async ({
  page,
  context,
}) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/chart');
  await ready(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const second = await context.newPage();
  await second.goto('/chart');
  await ready(second);
  await select(page, 'Color mode', 'Light');
  await expect(second.locator('html')).toHaveAttribute('data-theme', 'light');
  await openAppearance(page);
  await page.getByRole('button', { name: 'Mint', exact: true }).click();
  await expect(second.locator('html')).toHaveCSS('--accent', '#14b8a6');
  await page.keyboard.press('Escape');
  await select(page, 'Language', 'Tiếng Việt');
  await expect(second.locator('html')).toHaveAttribute('lang', 'vi');
  await second.close();
});
test('custom color remains personal while global sizing has no guest controls', async ({
  page,
}) => {
  await page.goto('/chart');
  await ready(page);
  await openAppearance(page);
  await page.getByRole('button', { name: 'Custom accent' }).click();
  await page.locator('.color-field input').last().fill('#dd4477');
  await page.locator('.color-field input').last().press('Enter');
  await expect(page.locator('html')).toHaveCSS('--accent', /#dd4477/i);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('slider', { name: 'Corner radius' })).toHaveCount(0);
  await expect(page.getByRole('slider', { name: 'Text size' })).toHaveCount(0);
  await expect(page.locator('html')).toHaveCSS('--radius', '6px');
  await expect(page.locator('html')).toHaveCSS('font-size', '14px');
});
test('blocked storage keeps theme controls usable in the current session', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    for (const method of ['getItem', 'setItem', 'removeItem']) {
      Object.defineProperty(Storage.prototype, method, {
        value() {
          throw new Error('Blocked');
        },
      });
    }
  });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/chart');
  await ready(page);
  await select(page, 'Color mode', 'Dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(errors).toEqual([]);
});
test('a failed route resource stays gated and retry recovers', async ({ page }) => {
  await page.route('**/branding/zonet-logo-white.svg', (route) => route.abort());
  await page.goto('/chart', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('alert')).toContainText('Could not load this page.');
  await expect(page.locator('.route-content')).toHaveAttribute('data-ready', 'false');
  await page.unroute('**/branding/zonet-logo-white.svg');
  await page.getByRole('button', { name: 'Try again' }).click();
  await ready(page);
  await expect(page.getByRole('img', { name: /[1-9]\d* bars/ })).toBeVisible();
});
