import { expect, test } from '@playwright/test';

test.use({ reducedMotion: 'reduce', colorScheme: 'dark' });

test('watchlist search, market filters, favorites and symbol selection work after the layout refresh', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/chart');
  const watchlist = page.getByRole('region', { name: 'Watchlist', exact: true });
  await expect(watchlist).toBeVisible();
  await watchlist
    .getByRole('textbox', { name: 'Search watchlist', exact: true })
    .fill('no-such-market');
  await expect(watchlist.getByText('No matching symbols', { exact: true })).toBeVisible();
  await watchlist.getByRole('button', { name: 'Clear filters', exact: true }).click();
  await watchlist
    .getByRole('button', { name: 'Add EURUSD to favorites', exact: true })
    .click();
  await watchlist.getByRole('button', { name: /Market group/ }).click();
  await page.getByRole('option', { name: 'Favorites (1)', exact: true }).click();
  await expect(watchlist.locator('.watchlist-row')).toHaveCount(1);
  const symbol = watchlist.getByRole('button', { name: 'Select EURUSD', exact: true });
  await symbol.click();
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /EURUSD.*[1-9]\d* bars/,
  );
  expect((await watchlist.locator('.watchlist-row').boundingBox())!.height).toBe(48);
  const quote = watchlist.locator('.watchlist-row__quote');
  await expect(quote).toBeVisible();
  const rowBounds = (await watchlist.locator('.watchlist-row').boundingBox())!;
  const quoteBounds = (await quote.boundingBox())!;
  expect(quoteBounds.x + quoteBounds.width).toBeLessThanOrEqual(
    rowBounds.x + rowBounds.width,
  );
  await page.screenshot({ path: '.cache/watchlist-refined-dark.png' });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.screenshot({ path: '.cache/watchlist-refined-light.png' });
  await page.reload();
  await expect(
    page.getByRole('button', {
      name: 'Remove EURUSD from favorites',
      exact: true,
    }),
  ).toHaveAttribute('aria-pressed', 'true');
  expect(errors).toEqual([]);
});

test('the order editor is readable, saves levels and history has an honest retry state', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/chart');
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
  const snapshot = await (await page.request.get('/api/trading/state')).json();
  const placed = await page.request.post('/api/trading/trade', {
    data: {
      action: 'place',
      login: snapshot.account.login,
      server: snapshot.account.server,
      requestId: crypto.randomUUID(),
      symbol: 'XAUUSD',
      side: 'BUY',
      kind: 'MARKET',
      quantity: 0.1,
      stopLoss: 2590,
      takeProfit: 2610,
    },
  });
  expect(placed.ok()).toBe(true);
  await page
    .getByRole('button', { name: 'Modify paper position 1', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Edit XAUUSD', exact: true });
  await expect(dialog).toBeVisible();
  await page.screenshot({ path: '.cache/order-editor-refined-dark.png' });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: '.cache/order-editor-refined-phone.png' });
  const bounds = (await dialog.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  await dialog.getByRole('spinbutton', { name: 'Stop loss', exact: true }).fill('2592');
  await dialog.getByRole('spinbutton', { name: 'Take profit', exact: true }).fill('2612');
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const position = (await (await page.request.get('/api/trading/state')).json())
    .positions[0];
  expect(position.stopLoss).toBe(2592);
  expect(position.takeProfit).toBe(2612);
  await page.setViewportSize({ width: 1440, height: 1000 });
  let fail = true;
  await page.route('**/api/trading/history', (route) =>
    fail
      ? route.fulfill({ status: 503, json: { detail: 'Unavailable' } })
      : route.continue(),
  );
  await page.getByRole('tab', { name: 'Trade History', exact: true }).click();
  await expect(
    page.getByRole('alert', { name: 'Trade history unavailable.', exact: true }),
  ).toBeVisible();
  fail = false;
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByText('No closed trades.', { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('watchlist rows on screen stream live prices without subscribing the whole market', async ({
  page,
}) => {
  const subscriptions: string[][] = [];
  page.on('websocket', (socket) => {
    if (!socket.url().includes('/ws/market')) {
      return;
    }
    socket.on('framesent', ({ payload }) => {
      try {
        const message = JSON.parse(String(payload)) as { watchlistSymbols?: string[] };
        if (Array.isArray(message.watchlistSymbols)) {
          subscriptions.push(message.watchlistSymbols);
        }
      } catch {
        // Not a subscription frame.
      }
    });
  });
  await page.goto('/chart');
  const watchlist = page.getByRole('region', { name: 'Watchlist', exact: true });
  await expect(watchlist).toBeVisible();
  // No favourite was starred: the visible rows are subscribed by themselves.
  await expect
    .poll(() => subscriptions.some((symbols) => symbols.includes('EURUSD')))
    .toBe(true);
  expect(Math.max(...subscriptions.map((symbols) => symbols.length))).toBeLessThanOrEqual(
    60,
  );
  await expect(watchlist.getByText('Live off')).toHaveCount(0);
});
