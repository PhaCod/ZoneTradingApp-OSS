import { expect, test } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });

test('chart retry notices use the app-level shared Alert host in both themes', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await page.route('**/api/{mt5,market}/candles/EURUSD?*', (route) =>
    route.fulfill({ status: 503, json: { detail: 'Temporary broker outage' } }),
  );
  await page.getByRole('button', { name: 'Search symbols', exact: true }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /EURUSD/ })
    .click();
  const alert = page.locator('.app-notifications .zt-alert[role="alert"]');
  await expect(alert).toContainText('Chart data unavailable');
  await expect(alert).toContainText('EURUSD');
  await expect(alert).not.toContainText('Temporary broker outage');
  await expect(page.locator('.chart-pane [role="alert"]')).toHaveCount(0);
  for (const theme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await alert.screenshot({ path: `.cache/shared-chart-notice-${theme}.png` });
    expect(
      await alert.evaluate((element) => getComputedStyle(element).backgroundColor),
    ).not.toBe('rgba(0, 0, 0, 0)');
  }
  await page.unroute('**/api/{mt5,market}/candles/EURUSD?*');
  await alert.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(alert).toHaveCount(0);
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /EURUSD.*[1-9]\d* bars/,
  );
  expect(errors).toEqual([]);
});

test('an older bridge derives newly added intervals without an unsupported-TF notice', async ({
  page,
}) => {
  await page.route('**/api/{mt5,market}/candles/XAUUSD?*', async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('timeframe') === '2m') {
      await route.fulfill({ status: 400, json: { detail: 'Unsupported timeframe: 2m' } });
    } else {
      await route.continue();
    }
  });
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await page.getByRole('button', { name: 'Open chart settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Chart settings', exact: true });
  await dialog.getByRole('tab', { name: 'Timeframes', exact: true }).click();
  await dialog.getByRole('button', { name: 'Toolbar interval 2m', exact: true }).click();
  await dialog.getByRole('button', { name: 'Close chart settings', exact: true }).click();
  await page
    .locator('.chart-toolbar')
    .getByRole('button', { name: '2m', exact: true })
    .click();
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /2m chart, [1-9]\d* bars/,
  );
  await expect(page.locator('.app-notifications [role="alert"]')).toHaveCount(0);
});
