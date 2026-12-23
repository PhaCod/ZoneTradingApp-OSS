import { expect, test } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });

test('shared popovers dismiss on an outside press and nested color controls stay open while edited', async ({
  page,
}) => {
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  const openSettings = async () => {
    await page
      .locator('.chart-navbar')
      .getByRole('button', { name: 'Settings', exact: true })
      .click();
    await expect(page.locator('.profile-menu')).toBeVisible();
  };
  // Outside presses land on the chart canvas, away from the right-aligned menus.
  const outside = () => page.mouse.click(200, page.viewportSize()!.height / 2);
  await openSettings();
  await page
    .locator('.profile-menu')
    .getByRole('button', { name: /Appearance/ })
    .click();
  await expect(page.locator('.appearance-panel')).toBeVisible();
  await page.getByRole('button', { name: 'Custom accent', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Custom accent hex', exact: true })
    .fill('#7355aa');
  await page
    .getByRole('textbox', { name: 'Custom accent hex', exact: true })
    .press('Enter');
  await expect(page.locator('.appearance-panel')).toBeVisible();
  await page.keyboard.press('Escape');
  await outside();
  await expect(page.locator('.appearance-panel')).toHaveCount(0);
  if (!(await page.locator('.profile-menu').isVisible())) {
    await openSettings();
  }
  await page
    .locator('.profile-menu')
    .getByRole('button', { name: /Color mode/ })
    .click();
  await expect(page.getByRole('listbox')).toBeVisible();
  await outside();
  await expect(page.getByRole('listbox')).toHaveCount(0);
});

test('chart dropdowns and indicator picker close outside without changing chart data', async ({
  page,
}) => {
  await page.goto('/chart');
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
  for (const name of ['Indicators', 'Chart type: Candles']) {
    await page.getByRole('button', { name, exact: true }).click();
    await expect(page.locator('.popover.zt-popover').first()).toBeVisible();
    // The wider indicator picker contains the old (600, 450) test point.
    // Use the viewport corner, outside both the centered picker and chart menus.
    await page.mouse.click(8, page.viewportSize()!.height - 8);
    await expect(page.locator('.popover.zt-popover')).toHaveCount(0);
  }
});
