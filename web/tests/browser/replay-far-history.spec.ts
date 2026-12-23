import { expect, type Page, test } from '@playwright/test';

const bars = /[1-9]\d* bars/;

async function replayFrom(page: Page, date: string) {
  await page
    .locator('.chart-toolbar')
    .getByRole('button', { name: 'Replay', exact: true })
    .click();
  await page.getByRole('button', { name: 'Replay start date', exact: true }).click();
  await page.getByRole('textbox', { name: 'Start date', exact: true }).fill(date);
  await page.getByRole('textbox', { name: 'Start hour', exact: true }).fill('10');
  await page.getByRole('textbox', { name: 'Start minute', exact: true }).fill('00');
  await page.getByRole('button', { name: 'Go to replay date', exact: true }).click();
}

test('replay starts years before the loaded chart and steps through history', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/chart');
  const chart = page.locator('.chart-pane [role="img"]').first();
  await expect(chart).toHaveAttribute('aria-label', bars);
  await replayFrom(page, '15/03/2023');
  await expect(chart).toHaveAttribute('aria-label', bars, { timeout: 30_000 });
  const next = page.getByRole('button', { name: 'Next step', exact: true });
  await expect(next).toBeEnabled();
  for (let step = 0; step < 5; step += 1) {
    await next.click();
  }
  await expect(chart).toHaveAttribute('aria-label', bars);
  await expect(page.locator('.replay-pane-notice')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a replay date without 30s tick history is refused instead of a blank pane', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/chart');
  const charts = page.locator('.chart-pane [role="img"]');
  await expect(charts.first()).toHaveAttribute('aria-label', bars);
  await page.getByRole('button', { name: 'Chart layout', exact: true }).click();
  await page
    .getByRole('button', { name: 'Two charts side by side', exact: true })
    .click();
  await expect(charts).toHaveCount(2);
  const panes = page.getByRole('region', { name: /^XAUUSD \S+ chart$/ });
  await panes
    .nth(1)
    .getByRole('button', { name: 'Chart timeframe', exact: true })
    .click();
  await page
    .getByRole('option', { name: '30s' })
    .or(page.getByRole('menuitem', { name: '30s' }))
    .first()
    .click();
  await expect(panes.nth(1)).toHaveAttribute('aria-label', 'XAUUSD 30s chart');
  await panes
    .nth(1)
    .getByRole('button', { name: 'Include chart in backtest', exact: true })
    .click();
  await expect(
    panes.nth(1).getByRole('button', { name: 'Remove chart from backtest', exact: true }),
  ).toBeVisible();
  // Brokers keep ticks only for recent months, so old 30s ranges are empty.
  await page.route(
    /\/api\/market\/candles\/[^?]+\?(?=.*timeframe=30s)(?=.*from=)/,
    (route) =>
      route.fulfill({ json: { symbol: 'XAUUSD', timeframe: '30s', candles: [] } }),
  );
  await replayFrom(page, '15/03/2023');
  await expect(
    page.getByText('No candle history available from this date. Try another date.'),
  ).toBeVisible({ timeout: 30_000 });
  await expect(charts.nth(1)).toHaveAttribute('aria-label', bars);
  expect(errors).toEqual([]);
});
