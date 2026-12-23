import { expect, test } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });

test('additional chart timeframes render, persist, and remain selectable per pane', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await expect(page.getByRole('button', { name: /All timeframes/ })).toHaveCount(0);
  await expect(
    page.locator('.chart-toolbar').getByRole('button', { name: '2m', exact: true }),
  ).toHaveCount(0);
  const frames = [
    '2m',
    '3m',
    '4m',
    '6m',
    '10m',
    '12m',
    '20m',
    '2h',
    '3h',
    '6h',
    '8h',
    '12h',
  ];
  await page.getByRole('button', { name: 'Open chart settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Chart settings', exact: true });
  await dialog.getByRole('tab', { name: 'Timeframes', exact: true }).click();
  for (const frame of frames) {
    await dialog
      .getByRole('button', { name: `Toolbar interval ${frame}`, exact: true })
      .click();
  }
  await dialog.screenshot({ path: '.cache/timeframe-settings.png' });
  await dialog.getByRole('button', { name: 'Close chart settings', exact: true }).click();
  for (const frame of frames) {
    await page
      .locator('.chart-toolbar')
      .getByRole('button', { name: frame, exact: true })
      .click();
    await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
      'aria-label',
      new RegExp(`${frame} chart, [1-9]\\d* bars`),
    );
  }
  await expect
    .poll(
      async () =>
        (await (await page.request.get('/api/workspaces')).json())[0]?.document.layout
          .panes[0].timeframe,
    )
    .toBe('12h');
  await page.reload();
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /12h chart, [1-9]\d* bars/,
  );
  await page.getByRole('button', { name: 'Chart layout', exact: true }).click();
  await page
    .getByRole('button', { name: 'Two charts side by side', exact: true })
    .click();
  const headers = page.getByRole('toolbar', { name: 'Chart pane controls', exact: true });
  await headers
    .first()
    .getByRole('button', { name: 'Chart timeframe', exact: true })
    .click();
  await page.getByRole('option', { name: '8h', exact: true }).click();
  await expect(
    headers.first().getByRole('button', { name: 'Chart timeframe', exact: true }),
  ).toHaveText('8h');
  await expect(
    headers.last().getByRole('button', { name: 'Chart timeframe', exact: true }),
  ).not.toHaveText('8h');
  expect(errors).toEqual([]);
});

test('live volume watch displays Friday history during a Sunday market closure', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-11-29T13:00:00Z'));
  let latestRequests = 0;
  await page.route('**/api/{mt5,market}/candles/**', async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('strict') !== 'true') {
      await route.continue();

      return;
    }
    if (params.has('from') || params.has('to')) {
      await route.fulfill({ json: { candles: [] } });

      return;
    }
    latestRequests++;
    const start = Date.parse('2026-11-27T10:00:00Z') / 1000;
    const candles = Array.from({ length: Number(params.get('limit')) }, (_, index) => ({
      time: start - Number(params.get('limit')) * 60 + index * 60,
      open: 2600 + (index % 5),
      high: 2608 + (index % 5),
      low: 2595 + (index % 5),
      close: 2602 + (index % 5),
      volume: 100 + (index % 20),
    }));
    await route.fulfill({ json: { candles } });
  });
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await page.getByRole('button', { name: 'Indicators', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Search indicators', exact: true })
    .fill('Volume Watch');
  await page
    .getByRole('button', { name: 'Volume Watch · Multi-timeframe', exact: true })
    .click();
  await page
    .getByRole('textbox', { name: 'Search indicators', exact: true })
    .press('Escape');
  const watch = page.locator('section.volume-watch');
  for (const frame of ['M1', 'M2', 'M3']) {
    const row = watch
      .getByRole('row')
      .filter({ has: page.getByRole('rowheader', { name: frame, exact: true }) });
    await expect(row.locator('.zt-skeleton')).toHaveCount(0);
    await expect(row.locator('td')).toHaveCount(5);
    await expect(row).not.toContainText('No history in this range');
  }
  expect(latestRequests).toBeGreaterThanOrEqual(3);
  await watch.screenshot({ path: '.cache/watch-weekend-history.png' });
});
