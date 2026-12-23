import { expect, test, type Page } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });

async function signIn(page: Page, email: string) {
  const response = await page.request.post('/api/auth/register', {
    data: { email, password: 'password12345' },
  });
  expect(response.ok()).toBe(true);
  const session = await response.json();
  await page.addInitScript((value) => {
    localStorage.setItem('zonetrading.session', JSON.stringify(value));
    localStorage.setItem('zonetrading.locale', JSON.stringify('en'));
  }, session);

  return session;
}

async function openChartSettings(page: Page) {
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await page
    .getByRole('button', { name: 'Open chart settings', exact: true })
    .first()
    .click();
  const dialog = page.getByRole('dialog', { name: 'Chart settings', exact: true });
  await expect(dialog.getByRole('tab', { name: 'Chart', exact: true })).toBeVisible();

  return dialog;
}

test('global radius and font ignore old local overrides and guests cannot edit', async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      'zonetrading.appearance',
      JSON.stringify({ radius: 22, fontSize: 18 }),
    ),
  );
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await expect(page.locator('html')).toHaveCSS('--radius', '6px');
  await expect(page.locator('html')).toHaveCSS('font-size', '14px');
  const dialog = await openChartSettings(page);
  await expect(dialog.getByRole('tab', { name: 'Design', exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Global UI sizing' })).toHaveCount(0);
  expect(
    (
      await page.request.put('/api/application/design', {
        data: { revision: 0, document: { radius: 20, fontSize: 18 } },
      })
    ).status(),
  ).toBe(401);
});

test('a paper-only account has no sizing editor and the API rejects writes', async ({
  page,
}) => {
  const session = await signIn(page, 'paper-design@example.test');
  await page.goto('/chart');
  const dialog = await openChartSettings(page);
  await expect(dialog.getByRole('tab', { name: 'Design', exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Global UI sizing' })).toHaveCount(0);
  const response = await page.request.put('/api/application/design', {
    headers: { Authorization: `Bearer ${session.accessToken}` },
    data: { revision: 0, document: { radius: 20, fontSize: 18 } },
  });
  expect(response.status()).toBe(403);
});

test('an account with live access edits in Chart settings > Design and every visitor receives the global values', async ({
  page,
  browser,
}) => {
  const session = await signIn(page, 'design-admin@example.test');
  await page.goto('/chart');
  await expect(page.getByRole('region', { name: 'Global UI sizing' })).toHaveCount(0);
  const dialog = await openChartSettings(page);
  await dialog.getByRole('tab', { name: 'Design', exact: true }).click();
  const editor = dialog.getByRole('region', { name: 'Global UI sizing' });
  await expect(editor).toBeVisible();
  await editor.getByRole('slider', { name: 'Corner radius', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await editor.getByRole('slider', { name: 'Text size', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await editor.getByRole('button', { name: 'Apply globally', exact: true }).click();
  const visitor = await browser.newContext();
  try {
    await expect(page.locator('html')).toHaveCSS('--radius', '7px');
    await expect(page.locator('html')).toHaveCSS('font-size', '15px');
    const guest = await visitor.newPage();
    await guest.goto('http://127.0.0.1:5174/chart');
    await expect(guest.locator('html')).toHaveCSS('--radius', '7px');
    await expect(guest.locator('html')).toHaveCSS('font-size', '15px');
    await page.goto('/chart');
    await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
    await expect(page.getByRole('region', { name: 'Global UI sizing' })).toHaveCount(0);
    await page
      .getByRole('button', { name: 'design-admin@example.test', exact: true })
      .click();
    await expect(
      page.getByRole('slider', { name: 'Corner radius', exact: true }),
    ).toHaveCount(0);
  } finally {
    const current = await (await page.request.get('/api/application/design')).json();
    const reset = await page.request.put('/api/application/design', {
      headers: { Authorization: `Bearer ${session.accessToken}` },
      data: { revision: current.revision, document: { radius: 6, fontSize: 14 } },
    });
    expect(reset.ok()).toBe(true);
    await visitor.close();
  }
});
