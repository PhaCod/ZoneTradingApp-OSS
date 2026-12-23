import { expect, test } from '@playwright/test';

test('a chart frame shows the logo loader, not the previous chart, while its data loads', async ({
  page,
}) => {
  let delay = false;
  await page.route('**/api/market/candles/**', async (route) => {
    if (delay && route.request().url().includes('timeframe=1w')) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    await route.continue();
  });
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  const chart = page.locator('.chart-pane [role="img"]').first();
  await expect(chart).toHaveAttribute('aria-label', /[1-9]\d* bars/);
  // Ready charts never show it.
  await expect(page.getByTestId('chart-loader')).toHaveCount(0);

  delay = true;
  await page.getByRole('button', { name: '1w', exact: true }).first().click();
  const loader = page.getByTestId('chart-loader');
  await expect(loader).toBeVisible();
  await expect(loader).toHaveAttribute('role', 'progressbar');
  // It covers the chart frame only; the app chrome stays usable.
  const frame = (await page.locator('[data-chart-plot]').first().boundingBox())!;
  const box = (await loader.boundingBox())!;
  expect(Math.abs(box.width - frame.width)).toBeLessThan(2);
  expect(Math.abs(box.height - frame.height)).toBeLessThan(2);
  await expect(page.getByTestId('route-loader')).toHaveCount(0);

  await expect(loader).toHaveCount(0, { timeout: 10_000 });
  await expect(chart).toHaveAttribute('aria-label', /1w chart, [1-9]\d* bars/);
});
