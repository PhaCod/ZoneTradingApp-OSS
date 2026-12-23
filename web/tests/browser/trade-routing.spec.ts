import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

const account = (instanceId: string, name: string, algo: boolean | null) => ({
  instanceId,
  name,
  role: 'trade',
  status: 'connected',
  connected: true,
  algoTradingEnabled: algo,
  server: `${name}-Demo`,
  account: {
    login: 7,
    server: `${name}-Demo`,
    currency: 'USD',
    balance: 1000,
    equity: 1010,
  },
});

async function signIn(page: Page, request: APIRequestContext) {
  const registration = await request.post('/api/auth/register', {
    data: {
      email: `trade-routing-${Date.now()}@example.test`,
      password: 'browser-trade-test-1',
    },
  });
  expect(registration.ok()).toBe(true);
  const session = await registration.json();
  await page.addInitScript((value) => {
    localStorage.setItem('zonetrading.session', JSON.stringify(value));
    localStorage.setItem('zonetrading.locale', '"en"');
  }, session);
}

async function mockTrading(page: Page) {
  const writes: { path: string; method: string; body: Record<string, unknown> }[] = [];
  await page.route('**/api/trading/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();
    if (method !== 'GET') {
      writes.push({ path, method, body: route.request().postDataJSON() });
    }

    if (path === '/api/trading/summary') {
      await route.fulfill({
        json: {
          user: { liveTrading: false, mode: 'paper', tradeInstances: ['ic', 'ft'] },
          dataSources: [
            {
              id: 'default',
              providerId: 'mt5',
              name: 'MetaTrader 5',
              connected: true,
              default: true,
            },
            {
              id: 'ic',
              providerId: 'mt5-ic',
              name: 'IC Markets',
              server: 'ICMarkets-Demo',
              logoUrl: 'https://example.test/ic.svg',
              connected: true,
              default: false,
            },
          ],
          tradeAccounts: [
            account('ic', 'IC Markets', true),
            account('ft', 'FTMO', false),
          ],
          defaultTerminalGranted: false,
        },
      });
    } else if (path === '/api/trading/copy/routes' && method === 'GET') {
      await route.fulfill({
        json: {
          revision: 1,
          routes: [
            {
              sourceId: 'mt5',
              targetInstanceId: 'ic',
              rules: { pairs: { XAUUSD: 'XAUUSD.m' }, prefix: '', suffix: '' },
            },
          ],
        },
      });
    } else if (path === '/api/trading/copy/routes' && method === 'PUT') {
      const body = route.request().postDataJSON();
      await route.fulfill({
        json: { revision: 2, routes: body.routes },
      });
    } else if (path === '/api/trading/copy/mapping/ft/suggest') {
      await route.fulfill({
        json: {
          instanceId: 'ft',
          suggestions: [
            {
              symbol: 'XAUUSD',
              dataSymbol: 'XAUUSD',
              current: { dataSymbol: 'XAUUSD', tradeSymbol: null, rule: null },
              currentExists: false,
              status: 'unique',
              candidates: [{ symbol: 'XAUUSDm', prefix: '', suffix: 'm' }],
              requiresConfirmation: false,
            },
          ],
        },
      });
    } else if (path === '/api/trading/copy/mapping/ft/resolve') {
      await route.fulfill({
        json: {
          instanceId: 'ft',
          symbol: 'XAUUSD',
          dataSymbol: 'XAUUSD',
          tradeSymbol: 'XAUUSDm',
          rule: 'pair',
          exists: true,
        },
      });
    } else if (path === '/api/trading/copy/orders' && method === 'POST') {
      const body = route.request().postDataJSON();
      await route.fulfill({
        json: {
          requestId: body.requestId,
          mode: 'paper',
          symbol: body.symbol,
          side: body.side,
          kind: body.kind,
          quantity: body.quantity,
          createdAt: Date.now(),
          legs: [
            {
              instanceId: 'ic',
              status: 'ok',
              ticket: 501,
              mappedSymbol: 'XAUUSD.m',
            },
            {
              instanceId: 'ft',
              status: 'skipped',
              code: 'route_not_configured',
              message: 'Connect this chart source to a symbol on the trading account.',
            },
          ],
        },
      });
    } else if (path.endsWith('/state')) {
      await route.fulfill({
        json: {
          mode: 'paper',
          liveAllowed: false,
          eventType: 'TradingSnapshot',
          asOf: Date.now(),
          account: {
            login: 7,
            server: 'Paper',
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
    } else {
      await route.fulfill({ status: 404, json: { detail: 'not mocked' } });
    }
  });

  return writes;
}

test('accounts panel exposes chart connections and no copy-group controls', async ({
  page,
  request,
}) => {
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await signIn(page, request);
  const writes = await mockTrading(page);
  await page.goto('/chart');
  await page.getByRole('button', { name: 'Accounts & MT5' }).click();
  const accountsPanel = page.getByRole('dialog', { name: 'Accounts & MT5' });
  await expect(accountsPanel.locator('[role="tablist"]')).toHaveCSS(
    'border-top-style',
    'none',
  );
  await expect(accountsPanel.locator('[role="tablist"]')).toHaveCSS('height', '34px');
  await expect(accountsPanel.locator('.accounts-panel__mode')).toHaveCSS(
    'border-top-style',
    'solid',
  );
  await expect(
    accountsPanel.getByRole('tab', { name: 'Workspaces', exact: true }),
  ).toHaveCount(0);
  await accountsPanel.getByRole('tab', { name: 'Trade accounts' }).click();
  await expect(accountsPanel.getByTestId('trade-account-ft')).toContainText('FTMO');
  await expect(accountsPanel.getByTestId('algo-ft')).toContainText('Algo off');
  await expect(
    accountsPanel.locator('.trade-account-list__badges .chip').first(),
  ).toHaveCSS('border-radius', '4px');
  await expect(accountsPanel.getByRole('tab', { name: 'Copy groups' })).toHaveCount(0);
  await accountsPanel
    .getByTestId('trade-account-ft')
    .getByRole('button', { name: 'Connect chart' })
    .click();
  const panel = page.getByRole('dialog', { name: 'Match symbols' });
  await expect(accountsPanel).toHaveCount(0);
  await expect(panel.getByLabel('Chart source')).toBeVisible();
  const routeEditor = panel.getByTestId('trade-route-mt5-ft');
  await expect(
    routeEditor.locator('.trade-route-editor__connection > .zt-select'),
  ).toHaveCSS('gap', '2px');
  const map = routeEditor.getByTestId('trade-route-map');
  const symbolRow = routeEditor.getByTestId('trade-symbol-route-mt5-XAUUSD');
  await expect(map.locator('[data-route-target="XAUUSD"]')).toHaveCount(0);
  const dropzone = map.getByTestId('trade-route-dropzone');
  await expect(dropzone).toBeVisible();
  await expect(dropzone).toContainText('Drop a chart symbol here');
  await map.locator('[data-route-source="XAUUSD"]').dragTo(dropzone);
  await expect(symbolRow).toBeVisible();
  await routeEditor.getByRole('button', { name: 'Trade symbol XAUUSD' }).click();
  await page.getByRole('option', { name: 'XAUUSDm' }).click();
  await symbolRow.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(symbolRow).toContainText('XAUUSDm');
  const savedIndicator = routeEditor.locator('.trade-route-editor__connection > .chip');
  await expect(savedIndicator).toHaveCSS('border-radius', '4px');
  const savedIndicatorCenterOffset = await routeEditor.evaluate((element) => {
    const trigger = element.querySelector<HTMLElement>(
      '.trade-route-editor__connection > .zt-select .select__trigger',
    );
    const indicator = element.querySelector<HTMLElement>(
      '.trade-route-editor__connection > .chip',
    );
    if (!trigger || !indicator) {
      return Number.POSITIVE_INFINITY;
    }

    const triggerBounds = trigger.getBoundingClientRect();
    const indicatorBounds = indicator.getBoundingClientRect();

    return Math.abs(
      triggerBounds.top +
        triggerBounds.height / 2 -
        (indicatorBounds.top + indicatorBounds.height / 2),
    );
  });
  expect(savedIndicatorCenterOffset).toBeLessThan(2);
  await expect(panel.locator('.trade-route-panel__body')).toHaveJSProperty(
    'scrollLeft',
    0,
  );
  await expect(panel.locator('.trade-route-panel__body')).toHaveJSProperty(
    'scrollWidth',
    await panel.locator('.trade-route-panel__body').evaluate((node) => node.clientWidth),
  );
  await expect(map.locator('[data-route-id="XAUUSD"]')).toHaveAttribute(
    'data-state',
    'connected',
  );
  await expect
    .poll(async () =>
      map.evaluate((element) => {
        const path = element.querySelector<SVGPathElement>('[data-route-id="XAUUSD"]');
        const source = element.querySelector<HTMLElement>('[data-route-source="XAUUSD"]');
        const target = element.querySelector<HTMLElement>('[data-route-target="XAUUSD"]');
        const svg = path?.ownerSVGElement;
        if (!path || !source || !target || !svg) {
          return false;
        }
        const origin = svg.getBoundingClientRect();
        const start = path.getPointAtLength(0);
        const end = path.getPointAtLength(path.getTotalLength());
        const a = source.getBoundingClientRect();
        const b = target.getBoundingClientRect();

        return (
          Math.abs(origin.x + start.x - a.right) < 1 &&
          Math.abs(origin.y + start.y - (a.top + a.height / 2)) < 1 &&
          Math.abs(origin.x + end.x - b.left) < 1 &&
          Math.abs(origin.y + end.y - (b.top + b.height / 2)) < 1
        );
      }),
    )
    .toBe(true);
  await page.screenshot({ path: '.cache/trade-route-map-dark.png' });
  const savedWrites = writes.filter(
    (item) => item.path === '/api/trading/copy/routes',
  ).length;
  await map
    .locator('[data-route-source="EURUSD"]')
    .dragTo(map.locator('[data-route-target="XAUUSD"]'));
  await expect(
    routeEditor.getByRole('button', { name: 'Trade symbol EURUSD' }),
  ).toBeVisible();
  expect(writes.filter((item) => item.path === '/api/trading/copy/routes')).toHaveLength(
    savedWrites,
  );
  await routeEditor.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(map.locator('[data-route-id="EURUSD"]')).toHaveCount(0);
  await routeEditor.getByRole('textbox', { name: 'Filter chart symbols' }).fill('XAU');
  await expect(map.locator('.trade-route-map__wire')).toHaveCount(1);

  const routeWrite = writes.find(
    (item) => item.path === '/api/trading/copy/routes' && item.method === 'PUT',
  );
  expect(routeWrite?.body.routes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        sourceId: 'mt5',
        targetInstanceId: 'ft',
        rules: expect.objectContaining({ pairs: { XAUUSD: 'XAUUSDm' } }),
      }),
    ]),
  );
  await symbolRow.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(map.locator('[data-route-id="XAUUSD"]')).toHaveCount(0);
  const savedRoutes = writes
    .filter((item) => item.path === '/api/trading/copy/routes' && item.method === 'PUT')
    .at(-1)?.body.routes as { targetInstanceId: string }[];
  expect(savedRoutes.some((item) => item.targetInstanceId === 'ft')).toBe(false);
  await panel.locator('.trade-route-panel__toolbar .select__trigger').click();
  await page.getByRole('option', { name: /IC Markets/ }).click();
  await expect(panel.getByTestId('trade-route-mt5-ic')).toBeVisible();
  await panel.getByRole('button', { name: 'Accounts & MT5', exact: true }).click();
  await expect(
    accountsPanel.getByRole('tab', { name: 'Trade accounts' }),
  ).toHaveAttribute('aria-selected', 'true');
});

for (const scenario of [
  {
    name: 'nothing is suggested',
    suggest: { status: 200, json: { instanceId: 'ft', suggestions: [] } },
    notice: 'Type its exact name',
  },
  {
    name: 'the trading account is offline',
    suggest: {
      status: 503,
      json: {
        detail: { code: 'instance_unavailable', message: 'MT5 instance offline.' },
      },
    },
    notice: 'The trading account is not connected',
  },
]) {
  test(`a trade symbol with an unusual suffix can be typed when ${scenario.name}`, async ({
    page,
    request,
  }) => {
    await signIn(page, request);
    await mockTrading(page);
    // Later routes win: this account's broker names gold "XAUUSD.prop".
    await page.route('**/api/trading/copy/mapping/ft/suggest', (route) =>
      route.fulfill(scenario.suggest),
    );
    const resolved: string[] = [];
    await page.route(/\/api\/trading\/copy\/mapping\/ft\/resolve/, async (route) => {
      const tradeSymbol = String(
        new URL(route.request().url()).searchParams.get('tradeSymbol'),
      );
      resolved.push(tradeSymbol);
      await route.fulfill({
        json: {
          instanceId: 'ft',
          symbol: 'XAUUSD',
          dataSymbol: 'XAUUSD',
          tradeSymbol,
          rule: 'pair',
          exists: true,
        },
      });
    });
    await page.goto('/chart');
    await page.getByRole('button', { name: 'Accounts & MT5' }).click();
    const accountsPanel = page.getByRole('dialog', { name: 'Accounts & MT5' });
    await accountsPanel.getByRole('tab', { name: 'Trade accounts' }).click();
    await accountsPanel
      .getByTestId('trade-account-ft')
      .getByRole('button', { name: 'Connect chart' })
      .click();
    const routeEditor = page
      .getByRole('dialog', { name: 'Match symbols' })
      .getByTestId('trade-route-mt5-ft');
    const map = routeEditor.getByTestId('trade-route-map');
    await map
      .locator('[data-route-source="XAUUSD"]')
      .dragTo(map.getByTestId('trade-route-dropzone'));
    const symbolRow = routeEditor.getByTestId('trade-symbol-route-mt5-XAUUSD');
    await expect(routeEditor).toContainText(scenario.notice);
    await symbolRow
      .getByRole('textbox', { name: 'Trade symbol XAUUSD' })
      .fill(' XAUUSD.prop ');
    await symbolRow.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(symbolRow).toContainText('XAUUSD.prop');
    expect(resolved).toEqual(['XAUUSD.prop']);
  });
}

test('connection map fits a light phone layout with horizontal scrolling inside the panel', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await signIn(page, request);
  await mockTrading(page);
  await page.goto('/chart');
  await page.getByRole('button', { name: 'Accounts & MT5' }).click();
  const panel = page.getByRole('dialog', { name: 'Accounts & MT5' });
  await panel.getByRole('tab', { name: 'Trade accounts' }).click();
  await panel.getByRole('button', { name: 'Connect chart' }).first().click();
  const mappingPanel = page.getByRole('dialog', { name: 'Match symbols' });
  const map = mappingPanel.getByTestId('trade-route-map');
  await expect(map.locator('[data-route-id="XAUUSD"]')).toHaveAttribute(
    'data-state',
    'connected',
  );
  const bounds = await mappingPanel.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(391);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  const scroll = map.locator('[data-overlayscrollbars-viewport]');
  await expect
    .poll(() => scroll.evaluate((node) => node.scrollWidth > node.clientWidth))
    .toBe(true);
  await scroll.evaluate((node) => {
    node.scrollLeft = node.scrollWidth;
  });
  await expect(map.locator('[data-route-target="XAUUSD"]')).toBeVisible();
  await page.screenshot({ path: '.cache/trade-route-map-phone.png' });
});

test('one direct order targets selected accounts and reports an unconnected route', async ({
  page,
  request,
}) => {
  await signIn(page, request);
  const writes = await mockTrading(page);
  await page.route(/\/api\/(?:market|mt5)\/symbols$/, async (route) => {
    const response = await route.fetch();
    const symbols = await response.json();
    await route.fulfill({
      json: symbols.map((item: Record<string, unknown>) => ({
        ...item,
        server: item.source === 'mt5' || !item.source ? 'ICMarketsSC-Demo' : item.server,
      })),
    });
  });
  await page.goto('/chart');
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
  await page.getByRole('button', { name: 'Orders', exact: true }).click();
  await page.getByRole('button', { name: 'Send to' }).click();
  const targetButton = page.locator('.order-target-select__trigger');
  await expect
    .poll(async () =>
      targetButton.evaluate((element) => {
        const container = element.closest('.ticket-targets');
        if (!container) {
          return Infinity;
        }
        const style = getComputedStyle(container);
        const expected =
          container.clientWidth -
          Number.parseFloat(style.paddingLeft) -
          Number.parseFloat(style.paddingRight);

        return Math.abs(element.getBoundingClientRect().width - expected);
      }),
    )
    .toBeLessThan(1);
  await page.getByText('FTMO', { exact: true }).click();
  await page.keyboard.press('Escape');
  const ticket = page.getByRole('form', { name: /order ticket/i });
  await expect(targetButton).toContainText('FTMO-Demo');
  await expect(ticket.locator('.ticket-mode')).toHaveCount(0);
  await expect(ticket.locator('.ticket-source')).toContainText('ICMarketsSC-Demo');
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    const header = await ticket.locator('.ticket-header').boundingBox();
    const targets = await ticket.locator('.ticket-targets').boundingBox();
    const toggle = await ticket
      .getByRole('button', { name: 'One-click market orders' })
      .boundingBox();
    expect(toggle!.x + toggle!.width).toBeLessThanOrEqual(header!.x + header!.width);
    expect(toggle!.y).toBeGreaterThanOrEqual(header!.y);
    expect(toggle!.y + toggle!.height).toBeLessThanOrEqual(header!.y + header!.height);
    await page.screenshot({
      path: `.cache/order-header-${colorScheme}.png`,
      clip: {
        x: header!.x,
        y: header!.y,
        width: header!.width,
        height: targets!.y + targets!.height - header!.y,
      },
    });
  }
  await page.getByRole('button', { name: 'Send to' }).click();
  await page.getByText('IC Markets', { exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(targetButton.locator('.order-target-select__count')).toHaveText('2');
  await ticket.getByRole('button', { name: /buy XAUUSD$/i }).click();
  const review = page.getByRole('dialog', { name: 'Confirm paper order' });
  await expect(review).toContainText('IC Markets');
  await expect(review).toContainText('FTMO');
  await review.getByRole('button', { name: 'Place paper order' }).click();
  await expect(page.getByTestId('direct-order-result')).toContainText('FTMO');
  await expect(page.getByTestId('direct-order-result')).toContainText(
    'Connect this chart source',
  );

  const orders = writes.filter(
    (item) => item.path === '/api/trading/copy/orders' && item.method === 'POST',
  );
  expect(orders).toHaveLength(1);
  expect(orders[0]!.body.targets).toEqual([
    { instanceId: 'ic', tradeSymbol: 'XAUUSD.m' },
    { instanceId: 'ft', tradeSymbol: null },
  ]);
});

test('symbol search keeps source filters in a row and categories in a dropdown', async ({
  page,
  request,
}) => {
  await signIn(page, request);
  await mockTrading(page);
  await page.route(/\/api\/(?:market|mt5)\/symbols$/, async (route) => {
    const response = await route.fetch();
    const symbols = (await response.json()).map((symbol: Record<string, unknown>) => ({
      ...symbol,
      category: symbol.name === 'XAUUSD' ? 'Metals' : 'Forex',
    }));
    await route.fulfill({
      json: [
        ...symbols,
        {
          id: 'TESTMETAL',
          name: 'TESTMETAL',
          source: 'mt5',
          category: 'Metals',
          tradable: true,
        },
      ],
    });
  });
  await page.goto('/chart');
  await page.getByRole('button', { name: 'Search symbols' }).click();
  const dialog = page.getByRole('dialog', { name: 'Search symbol' });
  await expect(dialog.getByRole('group', { name: 'Filter chart source' })).toBeVisible();
  await expect(dialog.locator('.source-filter-strip')).toBeVisible();
  await expect(dialog.getByRole('group', { name: 'Filter market type' })).toHaveCount(0);

  await dialog.getByRole('button', { name: 'Filter market type' }).click();
  await page.getByRole('option', { name: 'Metals' }).click();
  await expect(dialog.getByText('TESTMETAL', { exact: true })).toBeVisible();
  await expect(dialog.getByText('XAUUSD', { exact: true })).toBeVisible();
  await expect(dialog.getByText('EURUSD', { exact: true })).toHaveCount(0);
});

async function manySymbols(page: Page) {
  await page.route(/\/api\/(?:market|mt5)\/symbols$/, async (route) => {
    const response = await route.fetch();
    const originals = await response.json();
    await route.fulfill({
      json: [
        ...originals,
        ...Array.from({ length: 5000 }, (_, index) => ({
          ...originals[0],
          id: `SYMBOL${String(index).padStart(4, '0')}`,
          name: `SYMBOL${String(index).padStart(4, '0')}`,
          code: `SYMBOL${String(index).padStart(4, '0')}`,
          source: 'mt5',
          displayName: `Test instrument ${index}`,
        })),
      ],
    });
  });
}

test('five thousand matching symbols and target candidates keep a bounded DOM', async ({
  page,
  request,
}) => {
  await signIn(page, request);
  const writes = await mockTrading(page);
  await manySymbols(page);
  await page.route('**/api/trading/copy/mapping/ic/suggest', async (route) => {
    const code = route.request().postDataJSON().symbols[0];
    await route.fulfill({
      json: {
        instanceId: 'ic',
        suggestions: [
          {
            dataSymbol: code,
            current: { tradeSymbol: null },
            status: 'unique',
            candidates: Array.from({ length: 5000 }, (_, index) => ({
              symbol: `TARGET${String(index).padStart(4, '0')}`,
            })),
          },
        ],
      },
    });
  });
  await page.goto('/chart');
  await page.getByRole('button', { name: 'Accounts & MT5' }).click();
  const panel = page.getByRole('dialog', { name: 'Accounts & MT5' });
  await panel.getByRole('tab', { name: 'Trade accounts' }).click();
  await panel.getByRole('button', { name: 'Connect chart' }).first().click();
  const mappingPanel = page.getByRole('dialog', { name: 'Match symbols' });
  const map = mappingPanel.getByTestId('trade-route-map');
  await expect(map.locator('.trade-route-map__count').first()).toHaveText('5003');
  expect(await map.locator('[data-route-source]').count()).toBeLessThan(24);
  expect(await map.locator('.trade-route-map__wire').count()).toBeLessThan(48);
  const scroll = map.locator('[data-overlayscrollbars-viewport]');
  await scroll.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await expect(map.locator('[data-route-source="XAUUSD"]')).toBeVisible();
  expect(await map.locator('[data-route-source]').count()).toBeLessThan(24);
  await map.locator('[data-route-source="SYMBOL4999"] button').click();
  const select = mappingPanel.getByRole('button', { name: 'Trade symbol SYMBOL4999' });
  await expect(select).toBeVisible();
  await select.click();
  const list = page.getByRole('listbox', { name: 'Trade symbol SYMBOL4999' });
  await expect(list.getByRole('option').first()).toBeVisible();
  expect(await list.getByRole('option').count()).toBeLessThan(100);
  await list.press('End');
  await expect(list.getByRole('option', { name: 'TARGET4999' })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(select).toContainText('TARGET4999');
  await scroll.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await expect(select).toHaveCount(1);
  expect(await map.locator('[data-route-source]').count()).toBeLessThan(24);
  await scroll.evaluate((node) => {
    node.scrollTop = 0;
  });
  await expect(select).toBeVisible();
  await expect(select).toContainText('TARGET4999');
  await mappingPanel.getByRole('button', { name: 'Cancel', exact: true }).click();
  await mappingPanel
    .getByRole('textbox', { name: 'Filter chart symbols' })
    .fill('SYMBOL4999');
  await expect(map.locator('[data-route-source]')).toHaveCount(1);
  await expect(map.locator('[data-route-source="SYMBOL4999"]')).toBeVisible();
  expect(writes.filter((item) => item.method === 'PUT')).toHaveLength(0);
});

test('symbol search scrolls through every result and keeps keyboard selection outside its window', async ({
  page,
  request,
}) => {
  await signIn(page, request);
  await manySymbols(page);
  await page.goto('/chart');
  await page.getByRole('button', { name: 'Search symbols' }).click();
  const dialog = page.getByRole('dialog', { name: 'Search symbol' });
  const field = dialog.getByRole('textbox', { name: 'Search symbol' });
  await field.fill('SYMBOL');
  await expect(dialog.locator('.symbol-search-dialog__section').first()).toContainText(
    '5000',
  );
  expect(await dialog.locator('.symbol-search-result').count()).toBeLessThan(24);
  const scroll = dialog.locator(
    '.symbol-search-dialog__results [data-overlayscrollbars-viewport]',
  );
  await scroll.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await expect(dialog.getByText('SYMBOL4999', { exact: true })).toBeVisible();
  expect(await dialog.locator('.symbol-search-result').count()).toBeLessThan(24);
  await field.press('ArrowDown');
  await expect(dialog.getByText('SYMBOL0001', { exact: true })).toBeVisible();
  await field.fill('SYMBOL4999');
  await expect(dialog.locator('.symbol-search-result')).toHaveCount(1);
  await expect(dialog.getByText('SYMBOL4999', { exact: true })).toBeVisible();
  await field.press('Enter');
  await expect(dialog).toHaveCount(0);
  expect(await page.locator('.watchlist-row').count()).toBeLessThan(40);
});
