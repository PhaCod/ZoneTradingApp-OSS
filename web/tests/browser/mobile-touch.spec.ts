import { devices, expect, test, type Page } from '@playwright/test';

const { defaultBrowserType: _browser, ...iphone } = devices['iPhone 13'];
void _browser;

async function ready(page: Page) {
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
}

test.describe('desktop chart toolbar', () => {
  test.use({ colorScheme: 'dark', reducedMotion: 'reduce' });

  test('drawing and plugin menus escape the scrolling toolbar and use HeroUI tooltips', async ({
    page,
  }) => {
    await ready(page);
    const toolbar = page.getByRole('toolbar', { name: 'Chart toolbar' });
    await expect(toolbar.locator('button[title]')).toHaveCount(0);

    await toolbar.getByRole('button', { name: 'Drawing Tools' }).click();
    const drawing = page.getByRole('menu', { name: 'Drawing tools' });
    await expect(drawing).toBeVisible();
    expect((await drawing.boundingBox())!.height).toBeGreaterThan(200);
    await page.getByRole('menuitemradio', { name: 'Trend Line', exact: true }).click();
    await expect(drawing).toHaveCount(0);
    await expect(toolbar.getByRole('button', { name: 'Drawing Tools' })).toHaveClass(
      /text-primary/,
    );

    await toolbar.getByRole('button', { name: 'Chart Plugins' }).click();
    const crosshair = page.getByRole('menuitemcheckbox', { name: /Crosshair Highlight/ });
    await expect(crosshair).toBeVisible();
    await crosshair.click();
    await expect(crosshair).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');

    await page.mouse.move(600, 500);
    await toolbar.getByRole('button', { name: 'Replay', exact: true }).hover();
    await expect(page.getByRole('tooltip')).toHaveText('Open bar replay');
  });
});

test.describe('phone', () => {
  test.use({ ...iphone, colorScheme: 'dark', reducedMotion: 'reduce' });

  test('order sheet closes from its button, backdrop and Escape', async ({ page }) => {
    await ready(page);
    const sheet = page.getByRole('dialog', { name: 'Order panel' });
    const open = page.getByRole('button', { name: 'Open order panel' });

    await open.tap();
    await expect(sheet).toBeVisible();
    await page.getByRole('button', { name: 'Close order panel' }).tap();
    await expect(sheet).toHaveCount(0);

    await open.tap();
    // Tap the backdrop just above the sheet, wherever its content height puts it.
    const top = (await sheet.boundingBox())!.y;
    await page.touchscreen.tap(30, Math.max(1, top - 20));
    await expect(sheet).toHaveCount(0);

    await open.tap();
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
  });

  test('right panel opens as a closable sheet on phones', async ({ page }) => {
    await ready(page);
    const show = page.getByRole('button', { name: 'Show panel', exact: true });
    await show.scrollIntoViewIfNeeded();
    await show.tap();
    const sheet = page.getByRole('dialog', { name: 'Panels' });
    await expect(sheet.getByText('Watchlist').first()).toBeVisible();
    await sheet.getByRole('button', { name: 'Hide panel' }).tap();
    await expect(sheet).toHaveCount(0);
  });

  test('switches toggle from an imprecise finger tap', async ({ page }) => {
    await ready(page);
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
    await page.getByRole('button', { name: 'Open chart settings' }).tap();
    const wicks = page.getByRole('switch', { name: 'Wicks' });
    const before = await wicks.isChecked();
    const control = (await page
      .locator('.switch:has([aria-label="Wicks"]) [data-slot="switch-control"]')
      .boundingBox())!;
    // Just above the visible track: iOS retargets such taps' clicks, not their pointers.
    await page.touchscreen.tap(control.x + control.width / 2, control.y - 5);
    await expect(wicks).toBeChecked({ checked: !before });
  });

  test('workspace tabs scroll without covering the workspace menu', async ({ page }) => {
    await ready(page);
    const natural = (await page.locator('.workspace-menu-trigger').boundingBox())!.width;
    for (let index = 0; index < 3; index += 1) {
      await page.getByRole('button', { name: 'New workspace' }).tap();
    }
    const menu = (await page.locator('.workspace-menu-trigger').boundingBox())!;
    const strip = (await page.locator('.workspace-tab-strip').boundingBox())!;
    expect(menu.width).toBeGreaterThanOrEqual(natural - 0.5);
    expect(strip.x).toBeGreaterThanOrEqual(menu.x + menu.width - 1);
    await expect(
      page
        .locator('.workspace-tab-shell[data-active="false"] .workspace-tab-close')
        .first(),
    ).toBeHidden();
  });
});
