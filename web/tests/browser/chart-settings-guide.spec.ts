import { expect, test } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });

test('each chart settings tab explains its sections inside the dialog', async ({
  page,
}, testInfo) => {
  await page.goto('/chart');
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
  await page.getByRole('button', { name: 'Open chart settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Chart settings', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Guide for this tab', exact: true }).click();
  const guide = page.getByTestId('settings-guide');
  await expect(guide).toBeVisible();
  // Contained in the dialog, so the modal keeps focus and outside-press handling.
  expect(
    await guide.evaluate((element) => Boolean(element.closest('.chart-settings-dialog'))),
  ).toBe(true);
  const next = guide.getByRole('button', { name: 'Next', exact: true });
  await expect(next).toHaveCSS('border-top-left-radius', /^[0-6](\.\d+)?px$/);
  await next.click();
  await expect(guide.locator('.guide-tour__hole')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('settings-guide.png') });
  await page.keyboard.press('Escape');
  await expect(guide).toHaveCount(0);
  await expect(dialog).toBeVisible();
});
