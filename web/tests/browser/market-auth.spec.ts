import { expect, test } from '@playwright/test';

test('signed-in history and market sockets authenticate when guests are refused', async ({
  page,
  request,
}) => {
  const registration = await request.post('/api/auth/register', {
    data: {
      email: `market-auth-${Date.now()}@example.test`,
      password: 'browser-market-test-1',
    },
  });
  expect(registration.ok()).toBe(true);
  const session = await registration.json();
  let expectedToken: string = session.accessToken;
  const validTokens = new Set([expectedToken]);
  let acceptedSockets = 0;
  let acceptedHistory = 0;
  const rejectedRequests: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript((value) => {
    localStorage.setItem('zonetrading.session', JSON.stringify(value));
    localStorage.setItem('zonetrading.locale', '"en"');
  }, session);
  await page.route(/\/api\/(?:market|mt5)\//, async (route) => {
    const authorization = route.request().headers().authorization ?? '';
    if (!validTokens.has(authorization.replace(/^Bearer /, ''))) {
      rejectedRequests.push(new URL(route.request().url()).pathname);
      await route.fulfill({
        status: 401,
        json: { detail: { code: 'guest_access_disabled', message: 'Sign in.' } },
      });

      return;
    }
    if (route.request().url().includes('/candles/')) {
      acceptedHistory++;
    }
    await route.continue();
  });
  await page.routeWebSocket(/\/ws\/(?:market|mt5)(?:\?|$)/, (route) => {
    if (new URL(route.url()).searchParams.get('access_token') !== expectedToken) {
      rejectedRequests.push(new URL(route.url()).pathname);
      route.close({ code: 4401, reason: 'Sign in.' });

      return;
    }
    acceptedSockets++;
    route.connectToServer();
  });
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await expect(page.getByRole('img', { name: /XAUUSD.*[1-9]\d* bars/ })).toBeVisible();
  await expect.poll(() => acceptedHistory).toBeGreaterThan(0);
  await expect.poll(() => acceptedSockets).toBeGreaterThan(0);

  const previousConnections = acceptedSockets;
  const refreshed = await request.post('/api/auth/refresh', {
    data: { refreshToken: session.refreshToken },
  });
  expect(refreshed.ok()).toBe(true);
  const renewed = await refreshed.json();
  const nextSession = { ...session, ...renewed };
  expectedToken = nextSession.accessToken;
  validTokens.add(expectedToken);
  await page.evaluate((value) => {
    localStorage.setItem('zonetrading.session', JSON.stringify(value));
    window.dispatchEvent(new StorageEvent('storage', { key: 'zonetrading.session' }));
  }, nextSession);
  // If the issuer returns an identical access token, force a network reconnect.
  if (nextSession.accessToken === session.accessToken) {
    await page.context().setOffline(true);
    await page.context().setOffline(false);
  }
  await expect.poll(() => acceptedSockets).toBeGreaterThan(previousConnections);
  expect(rejectedRequests).toEqual([]);
  expect(errors).toEqual([]);
});
