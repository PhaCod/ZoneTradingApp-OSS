import { expect, test } from '@playwright/test';

test('the reviewed order goes only to the instance returned by the account snapshot', async ({
  page,
  request,
}) => {
  const registration = await request.post('/api/auth/register', {
    data: {
      email: `assigned-terminal-${Date.now()}@example.test`,
      password: 'browser-assigned-test-1',
    },
  });
  expect(registration.ok()).toBe(true);
  const session = await registration.json();
  await page.addInitScript((value) => {
    localStorage.setItem('zonetrading.session', JSON.stringify(value));
    localStorage.setItem('zonetrading.locale', '"en"');
  }, session);
  const writes: { path: string; body: Record<string, unknown> }[] = [];
  // Every trading write is intercepted. No request can reach a broker.
  await page.route('**/api/trading/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === 'POST') {
      writes.push({ path, body: route.request().postDataJSON() });
      await route.fulfill({
        status: path === '/api/trading/instances/abc/trade' ? 200 : 403,
        json: { retcode: 10009, order: 'test-order', deal: 'test-deal' },
      });

      return;
    }
    if (path.endsWith('/state')) {
      await route.fulfill({
        json: {
          mode: 'live',
          liveAllowed: true,
          instanceId: 'abc',
          eventType: 'TradingSnapshot',
          asOf: Date.now(),
          account: {
            login: 42,
            server: 'Assigned-Demo',
            company: 'Test',
            brokerLogoUrl: null,
            tradeMode: 0,
            currency: 'USD',
            balance: 10000,
            equity: 10000,
            margin: 0,
            freeMargin: 10000,
            tradingAllowed: true,
          },
          positions: [],
          orders: [],
        },
      });

      return;
    }
    await route.continue();
  });
  await page.goto('/chart');
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
  await page.getByRole('button', { name: 'Orders', exact: true }).click();
  const ticket = page.getByRole('form', { name: /XAUUSD.*order ticket/ });
  await expect(ticket.getByRole('button', { name: /buy XAUUSD$/i })).toBeEnabled();
  await ticket.getByRole('button', { name: /buy XAUUSD$/i }).click();
  const review = page.getByRole('dialog', { name: 'Confirm MT5 order' });
  await expect(review).toContainText('Assigned-Demo');
  await review.getByRole('button', { name: 'Send to MT5', exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({
    path: '/api/trading/instances/abc/trade',
    body: { login: 42, server: 'Assigned-Demo', action: 'place', symbol: 'XAUUSD' },
  });
  await expect(review).toHaveCount(0);
});
