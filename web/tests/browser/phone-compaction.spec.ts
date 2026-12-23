import { expect, test, type Page } from '@playwright/test';

test.use({ reducedMotion: 'reduce', hasTouch: true });

async function ready(page: Page) {
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
}

for (const [width, height] of [
  [390, 844],
  [360, 740],
] as const) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`phone ${width}x${height} ${colorScheme} keeps navbar, account and toolbar on one compact row`, async ({
      page,
    }) => {
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height });
      await ready(page);

      await expect
        .poll(() =>
          page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        )
        .toBe(true);

      for (const selector of [
        '.workspace-menu-trigger',
        '.workspace-tab-shell[data-active="true"]',
        '.workspace-navigation .workspace-tab',
      ]) {
        const box = (await page.locator(selector).first().boundingBox())!;
        expect(box.height, selector).toBeLessThanOrEqual(28);
      }

      const account = page.getByTestId('mobile-account-bar');
      await expect(account).toBeVisible();
      const accountBox = (await account.boundingBox())!;
      expect(accountBox.height).toBeLessThanOrEqual(26);
      const metricTops = await account.evaluate((element) =>
        [...element.children].map((child) =>
          Math.round(child.getBoundingClientRect().top),
        ),
      );
      expect(new Set(metricTops).size).toBe(1);

      const toolbar = page.getByRole('toolbar', { name: 'Chart toolbar' });
      const toolbarBox = (await toolbar.boundingBox())!;
      expect(toolbarBox.height).toBeLessThanOrEqual(34);
      expect(
        await toolbar.evaluate(
          (element) => element.scrollWidth <= element.clientWidth + 1,
        ),
      ).toBe(true);
      for (const name of [
        /^Timeframe: /,
        /^Chart type: /,
        /^Indicators/,
        /^Pine editor$/,
        /^Zone AI$/,
        /^More chart actions$/,
      ]) {
        const control = toolbar.getByRole('button', { name }).first();
        await expect(control).toBeInViewport({ ratio: 1 });
        const box = (await control.boundingBox())!;
        expect(
          Math.abs(box.y + box.height / 2 - (toolbarBox.y + toolbarBox.height / 2)),
        ).toBeLessThanOrEqual(3);
      }
      await expect(page.getByRole('button', { name: 'Search symbols' })).toBeInViewport();

      await toolbar.getByRole('button', { name: /^Timeframe: / }).click();
      await page.getByRole('menuitemradio', { name: '1h', exact: true }).click();
      await expect(toolbar.getByRole('button', { name: 'Timeframe: 1h' })).toBeVisible();

      await toolbar.getByRole('button', { name: 'More chart actions' }).click();
      const more = page.getByRole('menu', { name: 'More chart actions' });
      await expect(more).toBeVisible();
      await expect(more.getByRole('menuitem', { name: 'Object tree' })).toBeVisible();
      await expect(
        more.getByRole('menuitemcheckbox', { name: 'Session Breaks' }),
      ).toBeVisible();
      const menuBox = (await more.boundingBox())!;
      expect(menuBox.x).toBeGreaterThanOrEqual(0);
      expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(width);
      await page.screenshot({
        path: `.cache/phone-compaction-${width}-${colorScheme}-more.png`,
      });
      await page.keyboard.press('Escape');
      await expect(more).toHaveCount(0);
      await page.screenshot({
        path: `.cache/phone-compaction-${width}-${colorScheme}.png`,
      });
      expect(errors).toEqual([]);
    });
  }
}

test('desktop toolbar keeps inline timeframes and actions', async ({ page }) => {
  await ready(page);
  const toolbar = page.getByRole('toolbar', { name: 'Chart toolbar' });
  await expect(toolbar.locator('.chart-toolbar-timeframe').first()).toBeVisible();
  await expect(toolbar.getByRole('button', { name: 'More chart actions' })).toHaveCount(
    0,
  );
  await expect(toolbar.getByRole('button', { name: 'Object tree' })).toBeVisible();
  await expect(toolbar.getByRole('button', { name: 'Enter fullscreen' })).toBeVisible();
  await expect(page.getByTestId('mobile-account-bar')).toBeHidden();
});
