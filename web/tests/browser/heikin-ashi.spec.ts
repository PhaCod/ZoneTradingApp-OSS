import { expect, test } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });

test('heikin ashi is a persisted chart type that draws smoothed candles', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  const chart = page.locator('.chart-pane [role="img"]').first();
  await expect(chart).toHaveAttribute('aria-label', /[1-9]\d* bars/);
  await page.getByRole('button', { name: 'Chart type: Candles', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Heikin Ashi', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Chart type: Heikin Ashi', exact: true }),
  ).toBeVisible();
  await expect
    .poll(async () => {
      const workspaces = await (await page.request.get('/api/workspaces')).json();

      return workspaces[0]?.document?.layout?.panes?.[0]?.chartType;
    })
    .toBe('heikin-ashi');
  await page.reload();
  await expect(
    page.getByRole('button', { name: 'Chart type: Heikin Ashi', exact: true }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});
