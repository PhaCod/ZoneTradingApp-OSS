import { expect, test } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });

test('appearance settings stay inside their scrollable popover at large text sizes', async ({
  page,
}) => {
  await page.route('**/api/application/design', (route) =>
    route.fulfill({ json: { revision: 1, document: { radius: 6, fontSize: 18 } } }),
  );
  await page.addInitScript(() => {
    localStorage.setItem('zonetrading.locale', '"en"');
    localStorage.setItem(
      'zonetrading.appearance',
      JSON.stringify({
        preset: 'default',
        accent: '#006fee',
        radius: 5,
        fontSize: 18,
        vibrant: false,
      }),
    );
  });

  for (const viewport of [
    { width: 1440, height: 800 },
    { width: 390, height: 600 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto('/chart');
    await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
    await expect(page.locator('.grid-loader:not(.grid-loader--inline)')).toHaveCount(0);
    await expect(page.locator('html')).toHaveCSS('font-size', '18px');
    await page
      .locator('.chart-navbar')
      .getByRole('button', { name: 'Settings', exact: true })
      .click();
    await page
      .locator('.profile-menu')
      .getByRole('button', { name: /Appearance/ })
      .click();

    const popover = page
      .locator('.zt-dialog-popover')
      .filter({ has: page.locator('.appearance-panel') });
    await expect(popover).toBeVisible();
    await expect(popover).toHaveCSS('overflow-y', /auto|scroll/);
    await expect(popover).toHaveAttribute(
      'data-overlayscrollbars-viewport',
      /scrollbarHidden/,
    );
    const bounds = await popover.boundingBox();

    expect(bounds!.y).toBeGreaterThanOrEqual(0);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width);
    await popover.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });

    const reset = popover.getByRole('button', { name: 'Reset', exact: true });
    await expect(reset).toBeInViewport();
    await expect
      .poll(() =>
        popover.evaluate((element) => {
          const resetButton = element.querySelector('.appearance-reset-button');
          if (!resetButton) {
            return false;
          }
          const containerBounds = element.getBoundingClientRect();
          const buttonBounds = resetButton.getBoundingClientRect();

          return (
            buttonBounds.top >= containerBounds.top &&
            buttonBounds.bottom <= containerBounds.bottom + 1
          );
        }),
      )
      .toBe(true);
    await page.screenshot({
      path: `test-results/appearance-contained-${viewport.width}.png`,
    });
    await page.keyboard.press('Escape');
  }
});
