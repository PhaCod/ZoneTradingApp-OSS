import { expect, test } from '@playwright/test';

test('the desktop window controls end the navbar and drive the app', async ({ page }) => {
  await page.addInitScript(() => {
    const calls: string[] = [];
    (window as unknown as { desktopCalls: string[] }).desktopCalls = calls;
    const action = (name: string) => async (arg?: string) => {
      calls.push(arg ? `${name}:${arg}` : name);

      return true;
    };
    (window as unknown as { pywebview: unknown }).pywebview = {
      api: {
        update: action('update'),
        settings: action('settings'),
        guide: action('guide'),
        version: async () => '0.3.0',
        window_command: action('window'),
        window_begin: action('begin'),
        window_state: async () => ({ framed: true, maximized: false }),
      },
    };
  });
  await page.goto('/chart');
  const toolbar = page.getByRole('toolbar', { name: 'App controls' });
  await expect(toolbar).toBeVisible();
  const navbar = page.locator('.chart-navbar');
  const navBox = (await navbar.boundingBox())!;
  const viewport = page.viewportSize()!;
  // The close button reaches the window's top-right corner, inside the navbar.
  const close = toolbar.getByRole('button', { name: 'Close window' });
  const closeBox = (await close.boundingBox())!;
  expect(Math.round(closeBox.x + closeBox.width)).toBe(viewport.width);
  expect(closeBox.y + closeBox.height).toBeLessThanOrEqual(navBox.y + navBox.height);
  await toolbar.getByRole('button', { name: 'Update' }).click();
  // Title-bar tools read larger than HeroUI's 16px button icons.
  const icon = toolbar.getByRole('button', { name: 'App settings' }).locator('svg');
  expect((await icon.boundingBox())!.width).toBeGreaterThanOrEqual(19);
  await toolbar.getByRole('button', { name: 'App settings' }).click();
  await toolbar.getByRole('button', { name: 'User guide' }).click();
  await toolbar.getByRole('button', { name: 'Minimize' }).click();
  await toolbar.getByRole('button', { name: 'Maximize' }).click();
  await close.click();
  // Empty navbar space starts a native window move.
  const brandBox = (await page.locator('.chart-navbar-actions').boundingBox())!;
  await page.mouse.click(brandBox.x - 12, navBox.y + navBox.height / 2);
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { desktopCalls: string[] }).desktopCalls),
    )
    .toEqual([
      'update',
      'settings',
      'guide',
      'window:minimize',
      'window:maximize',
      'window:close',
      'begin:caption',
    ]);
});

test('ordinary browsers and Share links have no desktop controls', async ({ page }) => {
  await page.goto('/chart');
  await expect(page.locator('.chart-pane [role="img"]').first()).toBeVisible();
  await expect(page.getByRole('toolbar', { name: 'App controls' })).toHaveCount(0);
});
