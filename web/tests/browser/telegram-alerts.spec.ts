import { expect, test } from '@playwright/test';

test.use({ reducedMotion: 'reduce', colorScheme: 'dark' });

test('Telegram alert settings use the compact account-menu popover', async ({ page }) => {
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await page
    .locator('.chart-navbar')
    .getByRole('button', { name: 'Settings', exact: true })
    .click();
  const trigger = page
    .locator('.profile-menu')
    .getByRole('button', { name: /Telegram alerts/ });
  // Icon, label, state and chevron stay on one row.
  expect((await trigger.boundingBox())!.height).toBeLessThan(40);
  await page.locator('.profile-menu').screenshot({ path: '.cache/telegram-menu.png' });
  await trigger.click();
  const panel = page.locator('.telegram-alert-panel');
  await expect(panel).toBeVisible();
  expect(
    (await page.locator('.telegram-alert-popover').boundingBox())!.width,
  ).toBeLessThanOrEqual(264);
  await expect(panel.locator('.zt-field .label').first()).toHaveCSS('font-size', '11px');
  const token = panel.getByRole('textbox', { name: 'Bot token' });
  await expect(token).toHaveCSS('height', '30px');
  await expect(token).toHaveCSS('font-size', '11px');
  await token.fill('123456789:AAbbccddeeffgghhiijjkkllmmnnoopp');
  await panel.getByRole('textbox', { name: 'Chat ID' }).fill('42');
  await expect(panel.getByRole('button', { name: 'Send test' })).toBeEnabled();
  await page
    .locator('.telegram-alert-popover')
    .screenshot({ path: '.cache/telegram-panel.png' });
});
