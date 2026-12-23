import { expect, test } from '@playwright/test';

test('a replay pane keeps its candles when the live candle refetch fails', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/chart');
  const charts = page.locator('.chart-pane [role="img"]');
  await expect(charts.first()).toHaveAttribute('aria-label', /[1-9]\d* bars/);
  await page.getByRole('button', { name: 'Chart layout', exact: true }).click();
  await page
    .getByRole('button', { name: 'Two charts side by side', exact: true })
    .click();
  await expect(charts).toHaveCount(2);
  await expect(charts.first()).toHaveAttribute('aria-label', /[1-9]\d* bars/);
  // Starting replay refetches the latest candles; a busy MT5 worker fails them.
  await page.route(/\/api\/market\/candles\/[^?]+\?(?!.*from=)/, (route) =>
    route.fulfill({ status: 503, json: { detail: 'MT5 worker did not answer' } }),
  );
  await page
    .locator('.chart-toolbar')
    .getByRole('button', { name: 'Replay', exact: true })
    .click();
  await page.getByRole('button', { name: 'Random starting candle', exact: true }).click();
  await expect(charts.first()).toHaveAttribute('aria-label', /[1-9]\d* bars/);
  await expect(
    page.getByRole('button', { name: 'Next step', exact: true }),
  ).toBeEnabled();
  expect(errors).toEqual([]);
});
