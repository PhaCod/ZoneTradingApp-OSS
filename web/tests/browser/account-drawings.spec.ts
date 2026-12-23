import { expect, test, type Browser, type Page } from '@playwright/test';

test.use({ reducedMotion: 'reduce', colorScheme: 'dark' });

interface Session {
  accessToken: string;
  refreshToken: string;
  user: { id: string; email: string };
}

async function account(page: Page, email: string) {
  const response = await page.request.post('/api/auth/register', {
    data: { email, password: 'password12345' },
  });
  expect(response.ok()).toBe(true);
  const session: Session = await response.json();
  await installSession(page, session);

  return session;
}

async function installSession(page: Page, session: Session) {
  await page.addInitScript((value) => {
    localStorage.setItem('zonetrading.session', JSON.stringify(value));
    localStorage.setItem('zonetrading.locale', JSON.stringify('en'));
  }, session);
}

async function ready(page: Page) {
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
}

async function drawings(page: Page, session: Session, symbol = 'XAUUSD') {
  const response = await page.request.get(`/api/profile/drawings/${symbol}`, {
    headers: { Authorization: `Bearer ${session.accessToken}` },
  });
  expect(response.ok()).toBe(true);

  return (await response.json()).document.drawings as Array<{
    id: string;
    hidden?: boolean;
    locked?: boolean;
  }>;
}

async function draw(page: Page, fraction = 0.5) {
  await page
    .locator('.drawing-toolbar')
    .getByRole('button', { name: 'Lines', exact: true })
    .click();
  await page.getByRole('menuitemradio', { name: 'Horizontal Line', exact: true }).click();
  const box = (await page.locator('.chart-pane canvas').first().boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * fraction);
  await page.keyboard.press('Escape');
}

async function tree(page: Page) {
  const panel = page.getByRole('region', { name: 'Drawing objects', exact: true });
  if (await panel.isVisible()) {
    return panel;
  }
  const box = (await page.locator('.chart-pane canvas').first().boundingBox())!;
  await page.mouse.click(box.x + box.width / 4, box.y + box.height * 0.2, {
    button: 'right',
  });
  await page
    .getByRole('button', { name: 'Object tree', exact: true })
    .and(page.locator(':not(.chart-toolbar-object-tree)'))
    .click();
  await expect(panel).toBeVisible();

  return panel;
}

async function secondDevice(browser: Browser, session: Session) {
  const context = await browser.newContext({
    reducedMotion: 'reduce',
    colorScheme: 'dark',
  });
  const page = await context.newPage();
  await installSession(page, session);
  await page.goto('http://127.0.0.1:5174/chart');
  await ready(page);

  return { context, page };
}

test('account drawings are shared across workspaces and devices, with edits/deletes and owner isolation', async ({
  page,
  browser,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const session = await account(page, 'drawing-sync@example.test');
  await page.goto('/chart');
  await ready(page);
  await draw(page);
  await expect.poll(async () => (await drawings(page, session)).length).toBe(1);
  const originalDrawingId = (await drawings(page, session))[0]!.id;
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await drawings(page, session)).length).toBe(0);
  await page.keyboard.press('Control+Shift+z');
  await expect
    .poll(async () => (await drawings(page, session))[0]?.id)
    .toBe(originalDrawingId);
  await page.getByRole('button', { name: 'New workspace', exact: true }).click();
  await ready(page);
  const panel = await tree(page);
  await expect(panel.locator('.object-tree-row')).toHaveCount(1);
  await panel.getByRole('button', { name: 'Close drawing objects', exact: true }).click();
  const other = await secondDevice(browser, session);
  try {
    const remotePanel = await tree(other.page);
    await expect(remotePanel.locator('.object-tree-row')).toHaveCount(1);
    await remotePanel.getByRole('button', { name: 'Hide', exact: true }).click();
    await expect.poll(async () => (await drawings(page, session))[0]?.hidden).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const localPanel = await tree(page);
    await expect(
      localPanel.getByRole('button', { name: 'Show', exact: true }),
    ).toBeVisible();
    await remotePanel.getByRole('button', { name: /^Drawing actions:/ }).click();
    await other.page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect.poll(async () => (await drawings(page, session)).length).toBe(0);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(
      localPanel.getByRole('status', { name: 'No drawings yet', exact: true }),
    ).toBeVisible();
    await page.reload();
    await ready(page);
    await expect(
      (await tree(page)).getByRole('status', { name: 'No drawings yet', exact: true }),
    ).toBeVisible();
    const stranger = await browser.newContext();
    try {
      const third = await stranger.newPage();
      const separate = await account(third, 'drawing-other@example.test');
      expect(await drawings(third, separate)).toEqual([]);
    } finally {
      await stranger.close();
    }
  } finally {
    await other.context.close();
  }
  expect(errors).toEqual([]);
});

test('unsent drawing edits survive reload and synchronize after connectivity returns', async ({
  page,
}) => {
  const session = await account(page, 'drawing-offline@example.test');
  let offline = true;
  await page.route('**/api/profile/drawings/**', (route) =>
    route.request().method() === 'PUT' && offline
      ? route.abort('failed')
      : route.continue(),
  );
  await page.goto('/chart');
  await ready(page);
  await draw(page);
  const notice = page.getByRole('alert', {
    name: 'Drawing sync needs attention',
    exact: true,
  });
  await expect(notice).toBeVisible();
  expect(await drawings(page, session)).toEqual([]);
  await page.reload();
  await ready(page);
  await expect((await tree(page)).locator('.object-tree-row')).toHaveCount(1);
  await expect(notice).toBeVisible();
  offline = false;
  await notice.getByRole('button', { name: 'Retry sync', exact: true }).click();
  await expect.poll(async () => (await drawings(page, session)).length).toBe(1);
  await expect(notice).toHaveCount(0);
});

test('simultaneous additions from two devices merge instead of overwriting each other', async ({
  page,
  browser,
}) => {
  const session = await account(page, 'drawing-concurrent@example.test');
  await page.goto('/chart');
  await ready(page);
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let waiting = false;
  let held = true;
  await page.route('**/api/profile/drawings/**', async (route) => {
    if (route.request().method() === 'PUT' && held) {
      waiting = true;
      await gate;
    }
    await route.continue();
  });
  await draw(page);
  await expect.poll(() => waiting).toBe(true);
  const other = await secondDevice(browser, session);
  try {
    await draw(other.page, 0.35);
    await expect.poll(async () => (await drawings(other.page, session)).length).toBe(1);
    held = false;
    release();
    await expect.poll(async () => (await drawings(page, session)).length).toBe(2);
    const result = await drawings(page, session);
    expect(new Set(result.map((drawing) => drawing.id)).size).toBe(2);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect((await tree(page)).locator('.object-tree-row')).toHaveCount(2);
  } finally {
    release();
    await other.context.close();
  }
});

test('competing drawing edits require a choice and can be kept as separate copies', async ({
  page,
}) => {
  const session = await account(page, 'drawing-conflict@example.test');
  await page.goto('/chart');
  await ready(page);
  await draw(page);
  await expect.poll(async () => (await drawings(page, session)).length).toBe(1);
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let waiting = false;
  let held = true;
  await page.route('**/api/profile/drawings/**', async (route) => {
    if (route.request().method() === 'PUT' && held) {
      waiting = true;
      await gate;
    }
    await route.continue();
  });
  await (await tree(page)).getByRole('button', { name: 'Hide', exact: true }).click();
  try {
    await expect.poll(() => waiting).toBe(true);
    const remote = await (
      await page.request.get('/api/profile/drawings/XAUUSD', {
        headers: { Authorization: `Bearer ${session.accessToken}` },
      })
    ).json();
    remote.document.drawings[0].hidden = false;
    const saved = await page.request.put('/api/profile/drawings/XAUUSD', {
      headers: { Authorization: `Bearer ${session.accessToken}` },
      data: { revision: remote.revision, document: remote.document },
    });
    expect(saved.ok()).toBe(true);
    held = false;
    release();
    const notice = page.getByRole('alert', {
      name: 'Drawing sync needs attention',
      exact: true,
    });
    await expect(notice).toContainText('This drawing changed in another session');
    expect(await drawings(page, session)).toHaveLength(1);
    await notice
      .getByRole('button', { name: 'Save my edits as copies', exact: true })
      .click();
    await expect.poll(async () => (await drawings(page, session)).length).toBe(2);
    const result = await drawings(page, session);
    expect(
      result.find((item) => item.id === remote.document.drawings[0].id)?.hidden,
    ).toBe(false);
    expect(
      result.find((item) => item.id !== remote.document.drawings[0].id)?.hidden,
    ).toBe(true);
    await expect(notice).toHaveCount(0);
  } finally {
    held = false;
    release();
  }
});

test('multi-chart compact controls share their style and remain reachable on a phone', async ({
  page,
}) => {
  await page.goto('/chart');
  await ready(page);
  await page.getByRole('button', { name: 'Chart layout', exact: true }).click();
  await page
    .getByRole('button', { name: 'Two charts side by side', exact: true })
    .click();
  const toolbars = page.getByRole('toolbar', {
    name: 'Chart pane controls',
    exact: true,
  });
  await expect(toolbars).toHaveCount(2);
  await toolbars
    .first()
    .getByRole('button', { name: 'Chart timeframe', exact: true })
    .click();
  await page.getByRole('option', { name: '1h', exact: true }).click();
  await expect(
    toolbars.first().getByRole('button', { name: 'Chart timeframe', exact: true }),
  ).toHaveText('1h');
  await toolbars
    .first()
    .getByRole('button', { name: 'Chart symbol', exact: true })
    .click();
  // Pane symbol controls open the shared Ctrl+K symbol search dialog.
  const search = page.getByRole('dialog', { name: 'Search symbols', exact: true });
  await search
    .getByRole('textbox', { name: 'Search symbols', exact: true })
    .fill('EURUSD');
  await search
    .getByRole('button', { name: /EURUSD/ })
    .first()
    .click();
  await expect(
    toolbars.first().getByRole('button', { name: 'Chart symbol', exact: true }),
  ).toContainText('EURUSD');
  await toolbars
    .first()
    .getByRole('button', { name: 'Chart type: Candles', exact: true })
    .click();
  await page.getByRole('menuitemradio', { name: 'Line', exact: true }).click();
  await expect(
    toolbars.first().getByRole('button', { name: 'Chart type: Line', exact: true }),
  ).toBeVisible();
  await toolbars
    .first()
    .getByRole('button', { name: 'Chart preset', exact: true })
    .click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    // The user intentionally gives the symbol field a separate bordered surface.
    // The five compact controls share the manually styled size/radius/border.
    const controls = toolbars.first().locator('.pane-control:not(.pane-control--symbol)');
    const metrics = await controls.evaluateAll((buttons) =>
      buttons.map((button) => ({
        height: button.getBoundingClientRect().height,
        radius: getComputedStyle(button).borderRadius,
        border: getComputedStyle(button).borderTopWidth,
      })),
    );
    expect(metrics).toHaveLength(5);
    expect(new Set(metrics.map((item) => item.height)).size).toBe(1);
    expect(
      new Set(metrics.map((item) => item.radius)).size,
      JSON.stringify(metrics),
    ).toBe(1);
    expect(new Set(metrics.map((item) => item.border)).size).toBe(1);
    expect(metrics.every((item) => item.height >= 24)).toBe(true);
    await page.screenshot({
      path: `.cache/pane-controls-${colorScheme}.png`,
      clip: { x: 0, y: 0, width: 1440, height: 140 },
    });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const toolbar = toolbars.first();
  await toolbar.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
  });
  await expect(
    toolbar.getByRole('button', { name: 'Include chart in backtest', exact: true }),
  ).toBeInViewport();
  await toolbar
    .getByRole('button', { name: 'Include chart in backtest', exact: true })
    .click();
  await expect(
    toolbar.getByRole('button', { name: 'Remove chart from backtest', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  ).toBe(true);
});
