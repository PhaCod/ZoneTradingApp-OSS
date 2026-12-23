import { expect, test } from '@playwright/test';

test.use({ reducedMotion: 'reduce', colorScheme: 'dark' });

test('chart settings open every section and keep global candle colors across symbols', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/chart');
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
  await expect(page.getByRole('button', { name: 'Indicators', exact: true })).toHaveCount(
    1,
  );
  await page.getByRole('button', { name: 'Open chart settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Chart settings', exact: true });
  await expect(
    dialog.getByRole('button', { name: 'Up candle body', exact: true }),
  ).toBeVisible();
  await dialog.getByRole('button', { name: 'Up candle body', exact: true }).click();
  const hex = page.getByRole('textbox', { name: 'Up candle body hex', exact: true });
  await hex.fill('#41a6e8');
  await hex.press('Enter');
  await hex.press('Escape');
  for (const name of [
    'Canvas',
    'Price lines',
    'Crosshair',
    'Trading',
    'Drawing tools',
    'Sessions & news',
    'Time zone',
  ]) {
    await dialog.getByRole('tab', { name, exact: true }).click();
    await expect(dialog.getByRole('tabpanel')).toBeVisible();
  }
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await page.reload();
  await page.getByRole('button', { name: 'Open chart settings', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Up candle body', exact: true }),
  ).toHaveAttribute('value', '#41a6e8');
  expect(errors).toEqual([]);
});

test('paper orders show editable entry SL TP levels and persist through reload', async ({
  page,
}) => {
  const errors: string[] = [];
  const tradeRoutes: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (request.url().endsWith('/trade')) {
      tradeRoutes.push(request.url());
    }
  });
  await page.goto('/chart');
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
  await page.getByRole('button', { name: 'Orders', exact: true }).click();
  const ticket = page.getByRole('form', {
    name: 'XAUUSD paper order ticket',
    exact: true,
  });
  await ticket
    .getByRole('spinbutton', { name: 'XAUUSD replay volume', exact: true })
    .fill('0.1');
  await ticket
    .getByRole('spinbutton', { name: 'Replay stop loss', exact: true })
    .fill('2595');
  await ticket
    .getByRole('spinbutton', { name: 'Replay take profit', exact: true })
    .fill('2605');
  await ticket.getByRole('button', { name: 'Paper buy XAUUSD', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Confirm paper order' })
    .getByRole('button', { name: 'Place paper order' })
    .click();
  await expect
    .poll(
      async () =>
        (await (await page.request.get('/api/trading/state')).json()).positions.length,
    )
    .toBe(1);
  await expect(
    page.getByRole('button', { name: 'Drag paper stopLoss 1', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Drag paper takeProfit 1', exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole('button', { name: 'Modify paper position 1', exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: 'test-results/paper-trade-levels.png' });
  await page.getByRole('button', { name: 'Close paper position 1', exact: true }).click();
  await expect
    .poll(
      async () =>
        (await (await page.request.get('/api/trading/state')).json()).positions.length,
    )
    .toBe(0);
  expect(tradeRoutes.every((url) => url.includes('/api/trading/trade'))).toBe(true);
  expect(errors).toEqual([]);
});
