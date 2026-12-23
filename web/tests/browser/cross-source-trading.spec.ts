import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

for (const permitted of [true, false]) {
  test(`chart from data-only MT5 ${permitted ? 'executes on FTMO' : 'cannot bypass refused mapping'}`, async ({
    page,
    request,
  }) => {
    const registration = await request.post('/api/auth/register', {
      data: {
        email: `cross-${randomUUID()}@example.test`,
        password: 'browser-cross-test-1',
      },
    });
    expect(registration.ok()).toBe(true);
    const session = await registration.json();
    const route = await request.put('/api/trading/copy/routes', {
      headers: { Authorization: `Bearer ${session.accessToken}` },
      data: {
        revision: 0,
        routes: [
          {
            sourceId: 'mt5-data',
            targetInstanceId: 'ftmo',
            rules: {
              pairs: { XAUUSD: 'XAUUSDm' },
              prefix: '',
              suffix: '',
            },
          },
        ],
      },
    });
    expect(route.ok()).toBe(true);
    const symbol = 'mt5-data:XAUUSD';
    const paneId = randomUUID();
    const saved = await request.put(`/api/workspaces/${randomUUID()}`, {
      headers: { Authorization: `Bearer ${session.accessToken}` },
      data: {
        revision: 0,
        document: {
          version: 2,
          name: 'Data chart / FTMO execution',
          layout: {
            id: randomUUID(),
            version: 1,
            name: 'Chart',
            arrangement: '1',
            activePaneId: paneId,
            extensions: {},
            panes: [
              {
                id: paneId,
                symbol,
                timeframe: '5m',
                chartType: 'candles',
                showGrid: false,
                settings: { showBidLine: true, showAskLine: false, extensions: {} },
                indicators: [],
                drawings: [],
                drawingSets: {},
                viewport: null,
                extensions: {},
              },
            ],
          },
        },
      },
    });
    expect(saved.ok()).toBe(true);
    await page.addInitScript((value) => {
      localStorage.setItem('zonetrading.session', JSON.stringify(value));
      localStorage.setItem('zonetrading.locale', '"en"');
    }, session);
    await page.route(/\/api\/(?:market|mt5)\/symbols$/, async (route) => {
      const original = await (await route.fetch()).json();
      const gold = original.find((row: { name: string }) => row.name === 'XAUUSD');
      await route.fulfill({
        json: [...original, { ...gold, id: symbol, source: 'mt5-data', tradable: false }],
      });
    });
    const writes: { path: string; body: Record<string, unknown> }[] = [];
    let mappingReads = 0;
    await page.route('**/api/trading/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.includes('/copy/mapping/ftmo/resolve')) {
        mappingReads++;
        await route.fulfill(
          permitted
            ? {
                json: {
                  instanceId: 'ftmo',
                  symbol,
                  dataSymbol: 'XAUUSD',
                  tradeSymbol: 'XAUUSDm',
                  rule: 'pair',
                  exists: true,
                  price: {
                    available: true,
                    warning: true,
                    offset: 3,
                    offsetPercent: 0.12,
                  },
                },
              }
            : {
                status: 403,
                json: {
                  detail: {
                    code: 'data_source_not_granted',
                    message: 'Data source not granted.',
                  },
                },
              },
        );
      } else if (route.request().method() === 'POST') {
        // Every mutation is intercepted. Nothing can reach MT5 or a broker.
        writes.push({ path, body: route.request().postDataJSON() });
        await route.fulfill({ json: { retcode: 10009 } });
      } else if (path.endsWith('/state')) {
        await route.fulfill({
          json: {
            mode: 'live',
            liveAllowed: true,
            instanceId: 'ftmo',
            eventType: 'TradingSnapshot',
            asOf: Date.now(),
            account: {
              login: 42,
              server: 'FTMO-Test',
              company: 'Fake',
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
      } else {
        await route.continue();
      }
    });
    await page.goto('/chart');
    await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
      'aria-label',
      /[1-9]\d* bars/,
    );
    await page.getByRole('button', { name: 'Orders', exact: true }).click();
    const ticket = page.getByRole('form', { name: /XAUUSD.*order ticket/ });
    const buy = ticket.getByRole('button', { name: /buy .*XAUUSD$/i });
    if (!permitted) {
      await expect(
        page.getByRole('alert').filter({ hasText: 'Data source not granted.' }).first(),
      ).toBeVisible();
      await expect(buy).toBeDisabled();
      expect(writes).toEqual([]);

      return;
    }
    await expect(buy).toBeEnabled();
    await expect(
      page.getByRole('status').filter({ hasText: 'Send to: #42' }).first(),
    ).toContainText('XAUUSDm');
    await buy.click();
    const review = page.getByRole('dialog', { name: 'Confirm MT5 order' });
    await expect(review).toContainText('FTMO-Test');
    await expect(review).toContainText(symbol);
    await expect(review).toContainText('XAUUSDm');
    await expect(review).toContainText(
      'differences between feeds are not added automatically',
    );
    await page.screenshot({
      path: '.cache/cross-source-trading-review.png',
      animations: 'disabled',
    });
    await review.getByRole('button', { name: 'Send to MT5', exact: true }).click();
    await expect.poll(() => writes.length).toBe(1);
    expect(writes[0]).toMatchObject({
      path: '/api/trading/instances/ftmo/trade',
      body: { symbol, login: 42, server: 'FTMO-Test', action: 'place' },
    });
    expect(mappingReads).toBeGreaterThanOrEqual(2);
    await expect(review).toHaveCount(0);
  });
}
