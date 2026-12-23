import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

for (const symbol of ['EURUSD', 'mt5-data:XAUUSD']) {
  test(`${symbol} uses bounded initial history and preserves the native chart`, async ({
    page,
    request,
  }) => {
    const registration = await request.post('/api/auth/register', {
      data: {
        email: `paging-${randomUUID()}@example.test`,
        password: 'browser-history-test-1',
      },
    });
    expect(registration.ok()).toBe(true);
    const session = await registration.json();
    const paneId = randomUUID();
    const saved = await request.put(`/api/workspaces/${randomUUID()}`, {
      headers: { Authorization: `Bearer ${session.accessToken}` },
      data: {
        revision: 0,
        document: {
          version: 2,
          name: 'MT5 history paging',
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
      const rows = await (await route.fetch()).json();
      const gold = rows.find((row: { name: string }) => row.name === 'XAUUSD');
      await route.fulfill({
        json: [...rows, { ...gold, id: 'mt5-data:XAUUSD', source: 'mt5-data' }],
      });
    });
    const initialLimits: number[] = [];
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (
        decodeURIComponent(url.pathname).endsWith(`/candles/${symbol}`) &&
        !url.searchParams.has('from')
      ) {
        initialLimits.push(Number(url.searchParams.get('limit')));
      }
    });
    await page.goto('/chart');
    const chart = page.locator('.chart-pane [role="img"]').first();
    await expect(chart).toHaveAttribute('aria-label', /400 bars/);
    const canvas = chart.locator('canvas').first();
    await canvas.evaluate((element) => {
      element.dataset.instance = 'bounded-history';
    });
    // The former deep fetch fired after 400ms. Keep interacting beyond it.
    await page.getByRole('button', { name: 'Indicators', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'Search indicators' })).toBeVisible();
    await expect
      .poll(async () => {
        await page.waitForTimeout(750);

        return [...new Set(initialLimits)];
      })
      .toEqual([400]);
    await expect(canvas).toHaveAttribute('data-instance', 'bounded-history');
  });
}
