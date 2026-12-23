import { expect, test, type Page } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });

async function register(page: Page) {
  const response = await page.request.post('/api/auth/register', {
    data: {
      email: `appearance-${Date.now()}@example.test`,
      password: 'browser-password-123',
    },
  });
  expect(response.ok()).toBe(true);
  const session = await response.json();
  await page.addInitScript((value) => {
    localStorage.setItem('zonetrading.session', JSON.stringify(value));
    localStorage.setItem('zonetrading.locale', JSON.stringify('en'));
  }, session);

  return session;
}

test('account theme, accents and price line styles restore on a clean device and logout restores the guest', async ({
  page,
  browser,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const session = await register(page);
  const headers = { Authorization: `Bearer ${session.accessToken}` };
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await page.getByRole('button', { name: session.user.email, exact: true }).click();
  await page.getByRole('button', { name: /Color mode/ }).click();
  await page.getByRole('option', { name: 'Dark', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const profile = page.getByRole('dialog', { name: session.user.email, exact: true });
  await profile.getByRole('button', { name: 'Appearance', exact: true }).click();
  await page.getByRole('button', { name: 'Mint', exact: true }).click();
  await page.getByRole('dialog', { name: 'Appearance', exact: true }).press('Escape');
  await expect(page.getByRole('dialog', { name: 'Appearance', exact: true })).toHaveCount(
    0,
  );
  await profile.press('Escape');
  await expect(profile).toHaveCount(0);
  await expect
    .poll(
      async () =>
        (await (await page.request.get('/api/profile/chart-style', { headers })).json())
          .document.applicationAppearance?.preference,
    )
    .toBe('dark');
  await expect
    .poll(
      async () =>
        (await (await page.request.get('/api/profile/chart-style', { headers })).json())
          .document.applicationAppearance?.accent,
    )
    .toBe('#14b8a6');

  await page.getByRole('button', { name: 'Open chart settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Chart settings', exact: true });
  await dialog.getByRole('tab', { name: 'Price lines', exact: true }).click();
  for (const [label, value] of [
    ['Bid line width', '3'],
    ['Ask line width', '2'],
    ['Price label text size', '17'],
  ]) {
    const field = dialog.getByRole('spinbutton', { name: label, exact: true });
    await field.fill(value!);
    await field.press('Tab');
  }
  await dialog
    .getByRole('textbox', { name: 'Bid label title', exact: true })
    .fill('My bid');
  await dialog.getByRole('button', { name: 'Close chart settings', exact: true }).click();
  await expect
    .poll(async () => {
      const record = await (
        await page.request.get('/api/profile/chart-style', { headers })
      ).json();

      return [
        record.document.bidLineWidth,
        record.document.askLineWidth,
        record.document.currentPriceLabelFontSize,
        record.document.bidLabelTitle,
      ];
    })
    .toEqual(['3', '2', '17', 'My bid']);

  const device = await browser.newContext({ colorScheme: 'light' });
  const second = await device.newPage();
  await second.addInitScript((value) => {
    localStorage.setItem('zonetrading.session', JSON.stringify(value));
    localStorage.setItem('zonetrading.locale', JSON.stringify('en'));
  }, session);
  await second.goto('/chart');
  await expect(second.locator('html')).toHaveAttribute('data-theme', 'dark');
  await second.getByRole('button', { name: 'Open chart settings', exact: true }).click();
  const restored = second.getByRole('dialog', { name: 'Chart settings', exact: true });
  await restored.getByRole('tab', { name: 'Price lines', exact: true }).click();
  await expect(
    restored.getByRole('spinbutton', { name: 'Bid line width', exact: true }),
  ).toHaveValue('3');
  await expect(
    restored.getByRole('spinbutton', { name: 'Price label text size', exact: true }),
  ).toHaveValue('17');
  await restored.screenshot({ path: '.cache/account-price-line-settings.png' });
  await restored
    .getByRole('button', { name: 'Close chart settings', exact: true })
    .click();
  await second.getByRole('button', { name: session.user.email, exact: true }).click();
  await second.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(second.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(errors).toEqual([]);
  await device.close();
});
