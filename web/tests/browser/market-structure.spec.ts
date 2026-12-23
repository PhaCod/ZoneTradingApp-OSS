import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { readMarketFixtures } from '../../scripts/market-structure/history.ts';
import { calculateStructure } from '../../src/features/market-studies/calculations/structure.ts';

const samples = await readMarketFixtures();
test.use({ reducedMotion: 'reduce', colorScheme: 'dark' });

for (const symbol of ['XAUUSD', 'US100.cash', 'USTEC']) {
  test(`${symbol}: native structure renders captured broker history and restores after reload`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    // This test uses the captured feed; do not mix synthetic fixture ticks into it.
    await page.routeWebSocket('**/ws/mt5', () => {});
    await page.route('**/api/{mt5,market}/symbols', async (route) => {
      const response = await route.fetch();
      const symbols = await response.json();
      symbols.push({
        ...symbols[0],
        id: 'US100.cash',
        name: 'US100.cash',
        displayName: 'NASDAQ 100 Index, Spot CFD',
      });
      symbols.push({
        ...symbols[0],
        id: 'USTEC',
        name: 'USTEC',
        displayName: 'US Tech 100 Index',
      });
      await route.fulfill({ json: symbols });
    });
    await page.route('**/api/{mt5,market}/candles/**', async (route) => {
      const url = new URL(route.request().url());
      const name = decodeURIComponent(url.pathname.split('/').at(-1)!);
      const timeframe = url.searchParams.get('timeframe') ?? '15m';
      const sample = samples.find(
        (item) => item.symbol === name && item.timeframe === timeframe,
      );
      if (!sample) {
        await route.continue();

        return;
      }
      await route.fulfill({ json: { symbol: name, timeframe, candles: sample.bars } });
    });
    await page.request.get('/api/workspaces/session');
    const paneId = randomUUID();
    const saved = await page.request.put(`/api/workspaces/${randomUUID()}`, {
      data: {
        revision: 0,
        document: {
          version: 2,
          name: `${symbol} structure`,
          layout: {
            id: randomUUID(),
            version: 1,
            name: 'Structure',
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
                indicators: [
                  {
                    id: randomUUID(),
                    definitionId: 'ict.market-structure',
                    version: 1,
                    enabled: true,
                    inputs: {},
                    style: {},
                  },
                ],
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
    const sample = samples.find(
      (item) => item.symbol === symbol && item.timeframe === '5m',
    )!;
    const count = calculateStructure(sample.bars).length;
    expect(count).toBeGreaterThan(0);
    for (let visit = 0; visit < 2; visit++) {
      await page.goto('/chart');
      await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
      await expect(page.locator('[data-study="ict.market-structure"]')).toHaveAttribute(
        'data-lines',
        String(Math.min(50, count)),
      );
    }
    await page
      .locator('.chart-pane')
      .first()
      .screenshot({ path: `.cache/structure-${symbol}.png` });
    expect(errors).toEqual([]);
  });
}

test('structure settings persist separate detection scope, line styles and label typography', async ({
  page,
}) => {
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await page.getByRole('button', { name: 'Indicators', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search indicators', exact: true }).fill('MSS');
  await page
    .getByRole('button', { name: 'ICT · Market Structure (MSS / MSB)', exact: true })
    .click();
  await page
    .getByRole('textbox', { name: 'Search indicators', exact: true })
    .press('Escape');
  await page.getByRole('button', { name: 'Indicators', exact: true }).click();
  await page
    .getByRole('button', { name: /^Indicator settings(?::|$)/ })
    .last()
    .click();
  const dialog = page.getByRole('dialog', { name: /ICT.*Market Structure/ });
  await expect(dialog.getByRole('button', { name: /Internal swings/ })).toBeVisible();
  await dialog.getByRole('tab', { name: 'Appearance', exact: true }).click();
  const size = dialog.getByRole('textbox', { name: 'Label text size', exact: true });
  await size.fill('18');
  await size.press('Tab');
  await dialog
    .getByRole('textbox', { name: 'MSS label text', exact: true })
    .fill('CHoCH');
  await dialog.getByRole('textbox', { name: 'MSB label text', exact: true }).fill('BOS');
  await dialog.getByRole('button', { name: /MSS line style/ }).click();
  await page.getByRole('option', { name: 'Dotted', exact: true }).click();
  await dialog.screenshot({ path: '.cache/structure-label-settings.png' });
  await dialog.getByRole('button', { name: 'Close', exact: true }).first().click();
  await expect
    .poll(async () => {
      const records = await (await page.request.get('/api/workspaces')).json();

      return records[0]?.document.layout.panes[0]?.indicators[0]?.inputs;
    })
    .toMatchObject({
      structureMode: 'internal',
      mssConfirmation: 'close',
      textSize: 18,
      mssText: 'CHoCH',
      msbText: 'BOS',
      mssLineStyle: 'dotted',
    });
  await page.reload();
  await expect(page.locator('[data-study="ict.market-structure"]')).toHaveCount(1);
});
