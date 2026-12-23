import { expect, test } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });

test('removing ICT HTF Candles stays removed after persistence and reload', async ({
  page,
}) => {
  await page.goto('/chart');
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
  await page.getByRole('button', { name: 'Indicators', exact: true }).click();
  const search = page.getByRole('textbox', { name: 'Search indicators', exact: true });
  await search.fill('ICT HTF Candles');
  await page.getByRole('button', { name: 'ICT HTF Candles', exact: true }).click();
  await expect(
    page.getByRole('switch', { name: 'ICT HTF Candles', exact: true }),
  ).toHaveCount(1);
  const saved = async () => {
    const records = await (await page.request.get('/api/workspaces')).json();

    return (records[0]?.document.layout.panes[0].indicators ?? []).filter(
      (instance: { definitionId: string }) => instance.definitionId === 'legacy.ICT_HTF',
    );
  };
  await expect.poll(async () => (await saved()).length).toBe(1);
  await page
    .getByRole('button', { name: 'Remove indicator: ICT HTF Candles', exact: true })
    .click();
  await expect(
    page.getByRole('switch', { name: 'ICT HTF Candles', exact: true }),
  ).toHaveCount(0);
  await expect.poll(async () => (await saved()).length).toBe(0);
  await page.reload();
  await page.getByRole('button', { name: 'Indicators', exact: true }).click();
  await expect(
    page.getByRole('switch', { name: 'ICT HTF Candles', exact: true }),
  ).toHaveCount(0);
  expect(await saved()).toEqual([]);
});

test('a saved chart preset cannot resurrect a removed HTF indicator', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const preset = {
      id: 'htf-preset',
      name: 'HTF preset',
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
  await page.goto('/chart');
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
  await page.getByRole('button', { name: 'Indicators', exact: true }).click();
  const row = page.getByRole('switch', { name: 'ICT HTF Candles', exact: true });
  await expect(row).toHaveCount(1);
  const saved = async () => {
    const records = await (await page.request.get('/api/workspaces')).json();

    return (records[0]?.document.layout.panes[0].indicators ?? []).filter(
      (instance: { definitionId: string }) => instance.definitionId === 'legacy.ICT_HTF',
    );
  };
  await expect.poll(async () => (await saved()).length).toBe(1);
  await page
    .getByRole('button', { name: 'Remove indicator: ICT HTF Candles', exact: true })
    .click();
  await expect(row).toHaveCount(0);
  await expect.poll(async () => (await saved()).length).toBe(0);
  const presetIndicators = await page.evaluate(() => {
    const cache = JSON.parse(
      localStorage.getItem('zonetrading.account-preferences.guest')!,
    );

    return JSON.parse(cache.document.namespaces.trader.chartSymbolPresets)[0].indicators;
  });
  expect(presetIndicators).toEqual(['ICT_HTF']);
  await page.reload();
  await page.getByRole('button', { name: 'Indicators', exact: true }).click();
  await expect(row).toHaveCount(0);
  expect(await saved()).toEqual([]);
});
