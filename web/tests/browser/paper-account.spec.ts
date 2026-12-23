import { expect, test } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });

test('the paper account row is aligned and the balance can be reset after confirmation', async ({
  page,
}) => {
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await page
    .locator('.chart-navbar')
    .getByRole('button', { name: 'Settings', exact: true })
    .click();
  const menu = page.locator('.profile-menu');
  await expect(menu).toBeVisible();
  // The trading row uses the shared label/control columns of the rows below it.
  const tradingLabel = menu
    .locator('.profile-menu-trading .profile-setting-label')
    .first();
  const modeLabel = menu.locator('.profile-setting-row .profile-setting-label', {
    hasText: 'Mode',
  });
  const [trading, mode] = await Promise.all([
    tradingLabel.boundingBox(),
    modeLabel.boundingBox(),
  ]);
  expect(Math.abs(trading!.x - mode!.x)).toBeLessThanOrEqual(1);

  await menu.getByRole('button', { name: 'Reset paper balance' }).click();
  const dialog = page.getByRole('dialog', { name: 'Reset paper balance' });
  await expect(dialog).toBeVisible();
  const balance = dialog.getByRole('textbox', { name: 'Starting balance (USD)' });
  await balance.fill('12');
  await expect(dialog).toContainText('Enter a balance from 100 to 100,000,000.');
  await balance.fill('25,000');
  await dialog.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(async () => {
      const state = await (await page.request.get('/api/trading/state')).json();

      return state.account?.balance;
    })
    .toBe(25000);
});
