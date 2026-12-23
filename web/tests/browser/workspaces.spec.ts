import fs from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

test.use({ reducedMotion: 'reduce', colorScheme: 'dark' });

async function ready(page: Page) {
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await expect(page.locator('.grid-loader:not(.grid-loader--inline)')).toHaveCount(0);
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
}

async function saved(page: Page) {
  await expect(page.locator('.workspace-navigation [role="status"]')).toHaveText(
    'Saved to Core',
  );
}

async function chooseLayout(page: Page, name: string) {
  await page
    .locator('.chart-toolbar')
    .getByRole('button', { name: /Chart layout/ })
    .click();
  await page.getByRole('button', { name, exact: true }).click();
}

test('guest tabs persist in Core, closing preserves the layout, and templates roundtrip', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/chart');
  await ready(page);
  await saved(page);
  await chooseLayout(page, 'Two charts side by side');
  await expect(page.locator('.chart-pane')).toHaveCount(2);
  await saved(page);
  const records = await (await page.request.get('/api/workspaces')).json();
  expect(records).toHaveLength(1);
  expect(records[0].document.layout.arrangement).toBe('2-columns');
  expect(records[0].document.layout.panes).toHaveLength(2);
  await page.getByRole('button', { name: 'New workspace', exact: true }).click();
  await expect(page.locator('.workspace-tab-shell')).toHaveCount(2);
  await saved(page);
  await page.locator('.workspace-tab-close').last().click();
  await expect(page.locator('.workspace-tab-shell')).toHaveCount(1);
  expect(await (await page.request.get('/api/workspaces')).json()).toHaveLength(2);
  await page.getByRole('button', { name: 'Workspace menu', exact: true }).click();
  await page.getByRole('button', { name: 'Save as template…', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: 'Template name' }).fill('Research template');
  await dialog.getByRole('button', { name: 'Save template', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const templates = await (await page.request.get('/api/layout-templates')).json();
  expect(templates[0].document.layout.arrangement).toBe('2-columns');
  await page.getByRole('button', { name: 'Workspace menu', exact: true }).click();
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export template', exact: true }).click();
  const download = await downloadEvent;
  const exported = JSON.parse(await fs.readFile((await download.path())!, 'utf8'));
  expect(exported.format).toBe('zonetrading.layout-template');
  expect(exported.layout.panes).toHaveLength(2);
  expect(exported.layout.panes[0]).not.toHaveProperty('upColor');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Workspace menu', exact: true }).click();
  const chooserEvent = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import template', exact: true }).click();
  const chooser = await chooserEvent;
  await chooser.setFiles({
    name: 'research.zonetrading.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(exported)),
  });
  await expect(page.locator('.workspace-tab-shell')).toHaveCount(2);
  await saved(page);
  expect(await (await page.request.get('/api/workspaces')).json()).toHaveLength(3);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await ready(page);
  await saved(page);
  expect(await (await page.request.get('/api/workspaces')).json()).toHaveLength(3);
  expect(errors).toEqual([]);
});

test('symbol search and sign in use centered dialogs; global chart colors persist on the account', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/chart');
  await ready(page);
  await page
    .locator('.chart-navbar')
    .getByRole('button', { name: 'Search symbols', exact: true })
    .click();
  const search = page.getByRole('dialog');
  await search.getByRole('textbox').fill('EUR');
  await search.getByRole('button', { name: /EURUSD/ }).click();
  await expect(search).toHaveCount(0);
  await expect(page.locator('.chart-pane [role=img]').first()).toHaveAttribute(
    'aria-label',
    /EURUSD/,
  );
  await page
    .locator('.chart-navbar')
    .getByRole('button', { name: 'Sign in', exact: true })
    .click();
  const auth = page.getByRole('dialog');
  await auth.getByRole('button', { name: 'Create account', exact: true }).click();
  await auth
    .getByRole('textbox', { name: 'Email', exact: true })
    .fill(`browser-${Date.now()}@example.test`);
  await auth.getByLabel('Password', { exact: true }).fill('browser-workspace-password');
  await auth.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(auth).toHaveCount(0);
  await expect(
    page.locator('.chart-navbar').getByRole('button', { name: 'Sign in', exact: true }),
  ).toHaveCount(0);
  await ready(page);
  await chooseLayout(page, 'Two charts side by side');
  await page.locator('.profile-account-trigger').click();
  await expect(page.locator('.profile-account-trigger')).toHaveCSS(
    'border-top-width',
    '1px',
  );
  await expect(page.locator('.profile-menu').getByRole('heading')).toContainText(
    '@example.test',
  );
  await expect(
    page
      .locator('.profile-menu')
      .getByRole('button', { name: 'Chart appearance', exact: true }),
  ).toHaveCount(0);
  const token = await page.evaluate(
    () => JSON.parse(localStorage.getItem('zonetrading.session')!).accessToken,
  );
  const headers = { Authorization: `Bearer ${token}` };
  const profile = await (
    await page.request.get('/api/profile/chart-style', { headers })
  ).json();
  const response = await page.request.put('/api/profile/chart-style', {
    headers,
    data: {
      revision: profile.revision,
      document: { ...profile.document, background: '#223344' },
    },
  });
  expect(response.ok()).toBe(true);
  await saved(page);
  await page.reload();
  await ready(page);
  await expect(page.locator('.chart-pane canvas').first()).toBeVisible();
  const backgrounds = () =>
    page.locator('.chart-pane [role="img"]').evaluateAll((charts) =>
      charts.map((chart) => {
        const surface = chart.querySelector('canvas')!;

        return Array.from(
          surface.getContext('2d')!.getImageData(10, 10, 1, 1).data,
        ).slice(0, 3);
      }),
    );
  await expect.poll(backgrounds).toEqual([
    [34, 51, 68],
    [34, 51, 68],
  ]);
  await saved(page);
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage)) {
      if (key !== 'zonetrading.session') {
        localStorage.removeItem(key);
      }
    }
  });
  await page.reload();
  await ready(page);
  await expect.poll(backgrounds).toEqual([
    [34, 51, 68],
    [34, 51, 68],
  ]);
  expect(errors).toEqual([]);
});

test('native chart survives pan, symbol changes and responsive resize; drawings undo and redo', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/chart');
  await ready(page);
  const chart = page.locator('.chart-pane [role="img"]');
  const canvas = chart.locator('canvas').first();
  await canvas.evaluate((element) => {
    element.dataset.instance = 'original';
  });
  await page
    .locator('.drawing-toolbar')
    .getByRole('button', { name: 'Lines', exact: true })
    .click();
  await page.getByRole('menuitemradio', { name: 'Horizontal Line', exact: true }).click();
  const bounds = (await canvas.boundingBox())!;
  await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await saved(page);
  const drawingCount = async () => {
    const records = await (await page.request.get('/api/workspaces')).json();

    return records[0]?.document.layout.panes[0].drawings.length;
  };
  await expect.poll(drawingCount).toBe(1);
  await page.keyboard.press('Control+z');
  await expect.poll(drawingCount).toBe(0);
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(drawingCount).toBe(1);
  await page
    .locator('.chart-navbar')
    .getByRole('button', { name: 'Search symbols', exact: true })
    .click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /EURUSD/ })
    .click();
  await expect(chart).toHaveAttribute('aria-label', /[1-9]\d* bars/);
  await expect(canvas).toHaveAttribute('data-instance', 'original');
  await expect.poll(drawingCount).toBe(0);
  await page
    .locator('.chart-navbar')
    .getByRole('button', { name: 'Search symbols', exact: true })
    .click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /XAUUSD/ })
    .first()
    .click();
  await expect.poll(drawingCount).toBe(1);
  await page.mouse.move(bounds.x + bounds.width * 0.7, bounds.y + bounds.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.4, bounds.y + bounds.height * 0.3, {
    steps: 20,
  });
  await page.mouse.up();
  await expect(canvas).toHaveAttribute('data-instance', 'original');
  await page.setViewportSize({ width: 390, height: 700 });
  await expect
    .poll(() =>
      canvas.evaluate((element) =>
        Math.abs(
          (element as HTMLCanvasElement).width / devicePixelRatio -
            element.getBoundingClientRect().width,
        ),
      ),
    )
    .toBeLessThan(2);
  await expect(canvas).toHaveAttribute('data-instance', 'original');
  expect(errors).toEqual([]);
});

test('multiple indicator instances and bid/ask settings belong to individual charts', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/chart');
  await ready(page);
  await chooseLayout(page, 'Two charts side by side');
  await page.getByRole('button', { name: 'Indicators', exact: true }).first().click();
  await page.getByRole('button', { name: 'RSI', exact: true }).click();
  await page.getByRole('button', { name: 'RSI', exact: true }).click();
  await page
    .getByRole('button', { name: /^Indicator settings(?::|$)/ })
    .last()
    .click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: 'Period', exact: true }).fill('30');
  await dialog.getByRole('textbox', { name: 'Period', exact: true }).press('Tab');
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
  await page.keyboard.press('Escape');
  await expect(
    page.locator('.chart-pane').first().locator('.oscillator-label'),
  ).toHaveText(['RSI 14', 'RSI 30']);
  await page
    .getByRole('button', { name: 'Open chart settings', exact: true })
    .first()
    .click();
  await page
    .getByRole('dialog', { name: 'Chart settings', exact: true })
    .getByRole('tab', { name: 'Price lines', exact: true })
    .click();
  await page.getByRole('switch', { name: 'Ask line', exact: true }).focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('Escape');
  await saved(page);
  const records = await (await page.request.get('/api/workspaces')).json();
  const panes = records[0].document.layout.panes;
  expect(
    panes[0].indicators.map(
      (indicator: { inputs: { period: number } }) => indicator.inputs.period,
    ),
  ).toEqual([14, 30]);
  expect(panes[0].settings.showAskLine).toBe(true);
  expect(panes[1].settings.showAskLine).toBe(false);
  expect(panes[1].indicators).toEqual([]);
  expect(errors).toEqual([]);
});

test('delayed history prepend preserves the visible time range and native canvas', async ({
  page,
}) => {
  await page.goto('/chart');
  await ready(page);
  await saved(page);
  const canvas = page.locator('.chart-pane canvas').first();
  await canvas.evaluate((element) => {
    element.dataset.instance = 'history';
  });
  let release!: () => void;
  let requested = false;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/{mt5,market}/candles/**', async (route) => {
    if (new URL(route.request().url()).searchParams.has('from')) {
      requested = true;
      await gate;
    }
    await route.continue();
  });
  try {
    const bounds = (await canvas.boundingBox())!;
    for (let attempt = 0; attempt < 5 && !requested; attempt++) {
      await page.mouse.move(bounds.x + bounds.width * 0.15, bounds.y + bounds.height / 2);
      await page.mouse.down();
      await page.mouse.move(
        bounds.x + bounds.width * 0.85,
        bounds.y + bounds.height / 2,
        { steps: 10 },
      );
      await page.mouse.up();
    }
    await expect.poll(() => requested).toBe(true);
    await saved(page);
    const before = (await (await page.request.get('/api/workspaces')).json())[0].document
      .layout.panes[0].viewport;
    release();
    await expect
      .poll(async () =>
        Number(
          (
            await page.locator('.chart-pane [role="img"]').getAttribute('aria-label')
          )?.match(/(\d+) bars/)?.[1],
        ),
      )
      .toBeGreaterThan(400);
    await saved(page);
    const after = (await (await page.request.get('/api/workspaces')).json())[0].document
      .layout.panes[0].viewport;
    expect(after).toEqual(before);
    await expect(canvas).toHaveAttribute('data-instance', 'history');
  } finally {
    release();
  }
});

test('failed symbol history reveals a retry state and recovers without replacing the chart', async ({
  page,
}) => {
  await page.goto('/chart');
  await ready(page);
  const canvas = page.locator('.chart-pane canvas').first();
  await canvas.evaluate((element) => {
    element.dataset.instance = 'retry';
  });
  await page.route('**/api/{mt5,market}/candles/EURUSD?*', (route) =>
    route.fulfill({ status: 503, json: { detail: 'History temporarily unavailable' } }),
  );
  await page
    .locator('.chart-navbar')
    .getByRole('button', { name: 'Search symbols', exact: true })
    .click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /EURUSD/ })
    .click();
  await expect(page.getByRole('alert')).toContainText('Chart data unavailable');
  await expect(page.getByRole('alert')).toContainText('EURUSD');
  await page.unroute('**/api/{mt5,market}/candles/EURUSD?*');
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.locator('.chart-pane [role="img"]')).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
  await expect(canvas).toHaveAttribute('data-instance', 'retry');
});

test('shared popover styling reaches chart dialog and settings select surfaces', async ({
  page,
}) => {
  await page.goto('/chart');
  await ready(page);
  await page.addStyleTag({
    content:
      '.popover.zt-popover { border-radius: 3px !important; box-shadow: none !important; }',
  });
  await page.getByRole('button', { name: 'Indicators', exact: true }).first().click();
  await expect(page.locator('.zt-dialog-popover')).toHaveCSS('border-radius', '3px');
  await expect(page.locator('.zt-dialog-popover')).toHaveCSS('box-shadow', 'none');
  await page.keyboard.press('Escape');
  await page
    .getByRole('button', { name: 'Open chart settings', exact: true })
    .first()
    .click();
  await page
    .getByRole('dialog', { name: 'Chart settings', exact: true })
    .getByRole('tab', { name: 'Price lines', exact: true })
    .click();
  await page.getByRole('button', { name: /Price scale decimals$/ }).click();
  await expect(page.locator('.select__popover')).toHaveCSS('border-radius', '3px');
  await expect(page.locator('.select__popover')).toHaveCSS('box-shadow', 'none');
  await page.keyboard.press('Escape');
});
