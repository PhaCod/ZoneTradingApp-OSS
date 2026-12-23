import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });

test('HTF removal is independent between two panes sharing a preset', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const preset = {
      id: 'shared-htf',
      name: 'Shared HTF',
      symbol: 'XAUUSD',
      chartType: 'candles',
      indicators: ['ICT_HTF'],
      preferences: {},
      indicatorSettings: {},
    };
    localStorage.setItem(
      'zonetrading.account-preferences.guest',
      JSON.stringify({
        document: {
          version: 1,
          namespaces: {
            trader: {
              chartSymbolPresets: JSON.stringify([preset]),
              chartSymbolPresetDefaults: JSON.stringify({
                '["XAUUSD","15m"]': preset.id,
                '["XAUUSD","1h"]': preset.id,
              }),
            },
          },
        },
        base: null,
        revision: 0,
        dirty: false,
        imported: true,
      }),
    );
  });
  await page.request.get('/api/workspaces/session');
  const ids = [randomUUID(), randomUUID()];
  const recordId = randomUUID();
  const created = await page.request.put(`/api/workspaces/${recordId}`, {
    data: {
      revision: 0,
      document: {
        version: 2,
        name: 'HTF independent panes',
        layout: {
          id: randomUUID(),
          version: 1,
          name: 'Two charts',
          arrangement: '2-columns',
          activePaneId: ids[0],
          extensions: {},
          panes: ids.map((id, index) => ({
            id,
            symbol: 'XAUUSD',
            timeframe: index ? '1h' : '15m',
            chartType: 'candles',
            showGrid: false,
            settings: { showBidLine: true, showAskLine: false, extensions: {} },
            indicators: [
              {
                id: randomUUID(),
                definitionId: 'legacy.ICT_HTF',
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
          })),
        },
      },
    },
  });
  expect(created.ok()).toBe(true);
  await page.goto('/chart');
  const first = page.getByRole('region', { name: 'XAUUSD 15m chart', exact: true });
  const second = page.getByRole('region', { name: 'XAUUSD 1h chart', exact: true });
  await expect(first).toBeVisible();
  await expect(second).toBeVisible();
  await first.getByRole('button', { name: 'Indicators', exact: true }).click();
  await page
    .getByRole('button', { name: 'Remove indicator: ICT HTF Candles', exact: true })
    .click();
  const saved = async () => {
    const records = await (await page.request.get('/api/workspaces')).json();

    return records.find((record: { id: string }) => record.id === recordId).document
      .layout.panes;
  };
  await expect
    .poll(async () =>
      (await saved()).map((pane: { indicators: unknown[] }) => pane.indicators.length),
    )
    .toEqual([0, 1]);
  await page.keyboard.press('Escape');
  await second.getByRole('button', { name: 'Indicators', exact: true }).click();
  await expect(
    page.getByRole('switch', { name: 'ICT HTF Candles', exact: true }),
  ).toHaveCount(1);
  await page.keyboard.press('Escape');
  await page.reload();
  await first.getByRole('button', { name: 'Indicators', exact: true }).click();
  await expect(
    page.getByRole('switch', { name: 'ICT HTF Candles', exact: true }),
  ).toHaveCount(0);
  expect(
    (await saved()).map((pane: { indicators: unknown[] }) => pane.indicators.length),
  ).toEqual([0, 1]);
});
