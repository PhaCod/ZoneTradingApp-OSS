import { expect, test, type Page } from '@playwright/test';
import type { captureWorkspace } from '../../src/features/chart-assistant/model/workspace-context.ts';

test.use({ reducedMotion: 'reduce', colorScheme: 'dark' });

async function ready(page: Page) {
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
  await expect(page.locator('.workspace-navigation [role="status"]')).toHaveText(
    'Saved to Core',
  );
}

async function open(page: Page, personal = true) {
  await page
    .locator('.chart-toolbar')
    .getByRole('button', { name: 'Zone AI', exact: true })
    .click();

  const shell = page.getByRole('region', { name: 'Zone AI', exact: true });
  if (personal) {
    await shell.getByRole('tab', { name: 'Personal AI', exact: true }).click();
  }

  return shell.locator('.assistant-shell__pane:visible');
}

async function configure(panel: ReturnType<Page['locator']>, model = 'fixture-model') {
  await panel.waitFor({ state: 'visible' });
  const tab = panel.getByRole('tab', { name: 'Personal AI', exact: true });
  if (await tab.count()) {
    await tab.click();
  }
  await panel
    .page()
    .route('**/api/assistant/models', (route) =>
      route.fulfill({ json: { models: [model] } }),
    );
  await panel.getByLabel('API key', { exact: true }).fill('fake-private-key');
  await panel.getByText('Advanced · Enter a model ID', { exact: true }).click();
  await panel.getByRole('textbox', { name: 'Model ID', exact: true }).fill(model);
}

test('three providers keep keys in memory and AI drawings become editable persistent chart objects', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const requests: Record<string, unknown>[] = [];
  await page.route('**/api/assistant/models', async (route) => {
    const body = route.request().postDataJSON();
    expect(body.apiKey).toBe('fake-private-key');
    await route.fulfill({ json: { models: [`${body.provider}-fixture`] } });
  });
  await page.route('**/api/assistant/chat', async (route) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    if (body.messages.at(-1)?.content === 'Create an AI overlay') {
      await route.fulfill({
        json: {
          text: JSON.stringify({
            message: 'An AI overlay is ready.',
            pine: {
              title: 'AI Overlay',
              source: '//@version=6\nindicator("AI Overlay", overlay=true)\nplot(close)',
            },
            drawings: [],
          }),
        },
      });

      return;
    }
    const existing = body.context.drawings[0];
    await route.fulfill({
      json: {
        text: JSON.stringify({
          message: existing
            ? 'Moved the proposed support.'
            : 'A proposed support from the supplied gold snapshot.',
          drawings: existing
            ? [
                {
                  operation: 'update',
                  id: existing.id,
                  price: 2602,
                  text: 'Updated AI support',
                },
              ]
            : [
                {
                  operation: 'add',
                  type: 'horizontal',
                  price: 2600,
                  text: 'AI support',
                  color: '#3b82f6',
                },
              ],
        }),
      },
    });
  });
  await ready(page);
  const toolbar = page.locator('.chart-toolbar');
  const order = await Promise.all([
    toolbar.getByRole('button', { name: /Chart layout/ }).boundingBox(),
    toolbar.getByRole('button', { name: 'Pine editor', exact: true }).boundingBox(),
    toolbar.getByRole('button', { name: 'Zone AI', exact: true }).boundingBox(),
    toolbar.getByRole('button', { name: 'Enter fullscreen', exact: true }).boundingBox(),
  ]);
  expect(order.map((box) => box!.x)).toEqual(
    order.map((box) => box!.x).sort((a, b) => a - b),
  );
  const panel = await open(page);
  for (const provider of ['claude', 'gemini', 'openai']) {
    await panel.getByRole('button', { name: /Provider/ }).click();
    await page
      .getByRole('option', {
        name:
          provider === 'claude' ? 'Claude' : provider === 'gemini' ? 'Gemini' : 'OpenAI',
        exact: true,
      })
      .click();
    await panel.getByLabel('API key', { exact: true }).fill('fake-private-key');
    // No model ID or explicit load action is needed.
    await expect(panel.getByRole('button', { name: /Available models/ })).toBeVisible();
    await panel.getByRole('button', { name: /Available models/ }).click();
    await page
      .getByRole('option')
      .filter({ hasText: `${provider}-fixture` })
      .click();
  }
  await panel
    .getByRole('textbox', { name: 'Message AI', exact: true })
    .fill('Mark a gold support');
  await panel.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(
    panel.getByText('A proposed support from the supplied gold snapshot.'),
  ).toBeVisible();
  expect(requests[0]).toMatchObject({
    provider: 'openai',
    apiKey: 'fake-private-key',
    model: 'openai-fixture',
    context: { symbol: 'XAUUSD', timeframe: '15m', priceBasis: 'broker' },
  });
  const context = requests[0]!.context as {
    candles: { time: number }[];
    visibleRange: { from: number; to: number };
  };
  expect(context.candles.length).toBeGreaterThan(10);
  expect(context.candles.length).toBeLessThanOrEqual(300);
  expect(
    context.candles.every(
      (bar) =>
        bar.time >= context.visibleRange.from && bar.time <= context.visibleRange.to,
    ),
  ).toBe(true);
  await panel.getByRole('button', { name: 'Apply drawings', exact: true }).click();
  await expect(page.locator('.workspace-navigation [role="status"]')).toHaveText(
    'Saved to Core',
  );
  let records = await (await page.request.get('/api/workspaces')).json();
  let drawing = records[0].document.layout.panes[0].drawings.find(
    (item: { text: string }) => item.text === 'AI support',
  );
  expect(drawing).toMatchObject({ type: 'horizontal', price: 2600, text: 'AI support' });
  await panel
    .getByRole('textbox', { name: 'Message AI', exact: true })
    .fill('Move that support to 2602');
  await panel.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(panel.getByText('Moved the proposed support.')).toBeVisible();
  await panel.getByRole('button', { name: 'Apply drawings', exact: true }).click();
  await expect
    .poll(async () => {
      records = await (await page.request.get('/api/workspaces')).json();
      drawing = records[0].document.layout.panes[0].drawings.find(
        (item: { id: string }) => item.id === drawing.id,
      );

      return drawing.price;
    })
    .toBe(2602);
  await panel
    .getByRole('textbox', { name: 'Message AI', exact: true })
    .fill('Create an AI overlay');
  await panel.getByRole('button', { name: 'Send message', exact: true }).click();
  await panel.getByRole('button', { name: 'Apply to chart', exact: true }).click();
  await expect(page.locator('[data-pine-status="ready"]')).toHaveCount(1);
  await panel.screenshot({ path: '.cache/assistant-chart-dark.png' });
  await page.emulateMedia({ colorScheme: 'light' });
  await panel.screenshot({ path: '.cache/assistant-chart-light.png' });
  await page.setViewportSize({ width: 390, height: 640 });
  const bounds = (await panel.boundingBox())!;
  const sendBounds = (await panel
    .getByRole('button', { name: 'Send message', exact: true })
    .boundingBox())!;
  expect(sendBounds.x + sendBounds.width).toBeLessThanOrEqual(bounds.x + bounds.width);
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  await panel.screenshot({ path: '.cache/assistant-chart-phone.png' });
  expect(
    await page.evaluate(
      () => JSON.stringify(localStorage) + JSON.stringify(sessionStorage),
    ),
  ).not.toContain('fake-private-key');
  expect(JSON.stringify(records)).not.toContain('fake-private-key');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  const reopened = await open(page);
  await expect(reopened.getByLabel('API key', { exact: true })).toHaveValue('');
  expect(errors).toEqual([]);
});

test('automatic model discovery is searchable, cached per provider, and ignores a stale key response', async ({
  page,
}) => {
  const calls: string[] = [];
  await page.route('**/api/assistant/models', async (route) => {
    const body = route.request().postDataJSON();
    calls.push(body.apiKey);
    if (body.apiKey === 'old-key') {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      await route.fulfill({ json: { models: ['stale-model'] } }).catch(() => {});

      return;
    }
    if (body.apiKey === 'bad-key') {
      await route.fulfill({
        status: 401,
        json: { detail: 'AI provider rejected the API key or model access' },
      });

      return;
    }
    const catalog = Array.from({ length: 60 }, (_, index) => ({
      id: `model-${index}`,
      name: `Claude Model ${index}`,
    }));
    await route.fulfill({ json: { models: catalog.map((model) => model.id), catalog } });
  });
  await ready(page);
  const panel = await open(page);
  await panel.getByLabel('API key', { exact: true }).fill('old-key');
  await expect.poll(() => calls.includes('old-key')).toBe(true);
  await panel.getByLabel('API key', { exact: true }).fill('new-key');
  const picker = panel.getByRole('button', { name: /Available models/ });
  await expect(picker).toContainText('Claude Model 0');
  await picker.click();
  await page
    .getByRole('textbox', { name: 'Search models', exact: true })
    .fill('model-42');
  await expect(page.getByRole('option')).toHaveCount(1);
  await page
    .getByRole('textbox', { name: 'Search models', exact: true })
    .press('ArrowDown');
  await expect(page.getByRole('option')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(picker).toContainText('Claude Model 42');
  await picker.click();
  await page
    .getByRole('textbox', { name: 'Search models', exact: true })
    .fill('no such model');
  await expect(page.getByRole('option')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(
    page.getByRole('textbox', { name: 'Search models', exact: true }),
  ).toHaveCount(0);
  await panel.getByRole('button', { name: 'AI connection', exact: true }).click();
  await panel.getByRole('button', { name: 'AI connection', exact: true }).click();
  await expect(panel.getByRole('button', { name: /Available models/ })).toContainText(
    'Claude Model 42',
  );
  expect(calls.filter((key) => key === 'new-key')).toHaveLength(1);
  await panel.getByLabel('API key', { exact: true }).fill('bad-key');
  await expect(panel.getByRole('alert')).toContainText('rejected');
  await panel.getByText('Advanced · Enter a model ID', { exact: true }).click();
  await panel
    .getByRole('textbox', { name: 'Model ID', exact: true })
    .fill('manual-private-model');
  await expect(panel.getByRole('textbox', { name: 'Model ID', exact: true })).toHaveValue(
    'manual-private-model',
  );
  await panel.screenshot({ path: '.cache/assistant-model-settings.png' });
});

test('AI sees all four workspace panes, including a non-focused symbol and higher timeframes', async ({
  page,
}) => {
  const requests: { context: ReturnType<typeof captureWorkspace> }[] = [];
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await ready(page);
  const [record] = await (await page.request.get('/api/workspaces')).json();
  record.document.layout.arrangement = '4';
  const base = record.document.layout.panes[0];
  record.document.layout.panes = ['1m', '15m', '1h', '4h'].map((timeframe, index) => ({
    ...base,
    id: index ? `assistant-pane-${index}` : base.id,
    symbol: index === 3 ? 'USTEC' : 'XAUUSD',
    timeframe,
  }));
  const response = await page.request.put(`/api/workspaces/${record.id}`, {
    data: { revision: record.revision, document: record.document },
  });
  expect(response.ok()).toBe(true);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await expect(page.locator('.chart-pane')).toHaveCount(4);
  for (const chart of await page.locator('.chart-pane [role="img"]').all()) {
    await expect(chart).toHaveAttribute('aria-label', /[1-9]\d* bars/);
  }
  await page.route('**/api/assistant/chat', async (route) => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({
      json: {
        text: JSON.stringify({
          message: 'Compared gold M1, M15 and H1 with NAS H4.',
          drawings: [],
        }),
      },
    });
  });
  const panel = await open(page);
  await configure(panel);
  await expect(panel.locator('.assistant-panel__charts > span')).toHaveCount(4);
  await panel
    .getByRole('textbox', { name: 'Message AI', exact: true })
    .fill('Analyze all timeframes in this workspace');
  await panel.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(
    panel.getByText('Compared gold M1, M15 and H1 with NAS H4.'),
  ).toBeVisible();
  const context = requests[0]!.context;
  expect(context.workspace.layoutId).toBe(record.document.layout.id);
  expect(
    context.workspace.panes.map((pane: { symbol: string; timeframe: string }) => [
      pane.symbol,
      pane.timeframe,
    ]),
  ).toEqual([
    ['XAUUSD', '1m'],
    ['XAUUSD', '15m'],
    ['XAUUSD', '1h'],
    ['USTEC', '4h'],
  ]);
  for (const pane of context.workspace.panes) {
    expect(pane.status).toBe('ready');
    expect(pane.candles.length).toBeGreaterThan(10);
    expect(pane.candles.length).toBeLessThanOrEqual(180);
    expect(pane.priceBasis).toBe('broker');
  }
  expect(context.targetPaneId).toBe(base.id);
  await page.screenshot({ path: '.cache/assistant-workspace-four-charts.png' });
  expect(errors).toEqual([]);
});

test('AI repairs Pine with actual compiler feedback and inserts code into the same editor', async ({
  page,
}) => {
  let calls = 0;
  let initialSource = '';
  await page.route('**/api/assistant/chat', async (route) => {
    calls++;
    const body = route.request().postDataJSON();
    expect(body.context.pineSource).toContain('indicator(');
    if (calls === 1) {
      initialSource = body.context.pineSource;
    }
    if (calls === 2) {
      expect(JSON.stringify(body.messages)).toContain('unknownSeries');
    }
    await route.fulfill({
      json: {
        text: JSON.stringify({
          message: calls === 1 ? 'Initial draft.' : 'The compiler error is corrected.',
          pine: {
            title: 'AI Mean',
            source:
              calls === 1
                ? '//@version=6\nindicator("AI Mean")\nplot(unknownSeries)'
                : '//@version=6\nindicator("AI Mean", overlay=true)\nplot(ta.sma(close, 7), "Mean")',
          },
          drawings: [],
        }),
      },
    });
  });
  await ready(page);
  await page
    .locator('.chart-toolbar')
    .getByRole('button', { name: 'Pine editor', exact: true })
    .click();
  const editor = page.getByRole('dialog', { name: 'Pine editor', exact: true });
  await expect(editor.getByText(/Pine engine based/)).toHaveCount(0);
  await editor.getByRole('button', { name: 'Zone AI', exact: true }).click();
  const panel = editor.getByRole('region', { name: 'Zone AI', exact: true });
  await configure(panel);
  await panel
    .getByRole('textbox', { name: 'Message AI', exact: true })
    .fill('Write a mean indicator');
  await panel.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(panel.getByText('The compiler error is corrected.')).toBeVisible();
  await expect(panel.getByText('Compiled successfully', { exact: true })).toBeVisible();
  expect(calls).toBe(2);
  const sourceInput = editor.getByRole('textbox', {
    name: 'Pine Script source',
    exact: true,
  });
  await sourceInput.fill('//@version=6\nindicator("Manual edit")\nplot(close)');
  await panel.getByRole('button', { name: 'Use in editor', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('editor changed');
  await expect(sourceInput).toContainText('Manual edit');
  await sourceInput.fill(initialSource);
  await panel.getByRole('button', { name: 'Use in editor', exact: true }).click();
  await expect(
    editor.getByRole('textbox', { name: 'Pine Script source', exact: true }),
  ).toContainText('indicator("AI Mean"');
  await editor.screenshot({ path: '.cache/assistant-pine-dark.png' });
  await panel.getByRole('button', { name: 'Close AI assistant', exact: true }).click();
  await editor.getByRole('button', { name: 'Check script', exact: true }).click();
  await editor.getByRole('button', { name: 'Apply to chart', exact: true }).click();
  await expect(page.locator('[data-pine-status="ready"]')).toHaveCount(1);
  await expect(page.locator('.workspace-navigation [role="status"]')).toHaveText(
    'Saved to Core',
  );
  const records = await (await page.request.get('/api/workspaces')).json();
  expect(records[0].document.layout.panes[0].indicators[0]).toMatchObject({
    definitionId: 'pine.script',
    extensions: { pine: { title: 'AI Mean' } },
  });
});

test('invalid responses and cancellation do not mutate the chart', async ({ page }) => {
  await page.route('**/api/assistant/chat', async (route) => {
    await route.fulfill({
      json: { text: '{"message":"No execution","drawings":[{"operation":"trade"}]}' },
    });
  });
  await ready(page);
  const panel = await open(page);
  await configure(panel);
  await panel.getByRole('textbox', { name: 'Message AI', exact: true }).fill('Analyze');
  await panel.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('unsupported proposal');
  await page.unroute('**/api/assistant/chat');
  await page.route('**/api/assistant/chat', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await route
      .fulfill({
        json: {
          text: '{"message":"Late","drawings":[{"operation":"add","type":"horizontal","price":2600}]}',
        },
      })
      .catch(() => {});
  });
  await panel
    .getByRole('textbox', { name: 'Message AI', exact: true })
    .fill('Analyze again');
  await panel.getByRole('button', { name: 'Send message', exact: true }).click();
  await panel.getByRole('button', { name: 'Stop AI request', exact: true }).click();
  await expect(panel.getByText('Late', { exact: true })).toHaveCount(0);
  const records = await (await page.request.get('/api/workspaces')).json();
  expect(records[0].document.layout.panes[0].drawings).toEqual([]);
});

test('model pages load on demand and quota errors do not hide valid models or trigger probes', async ({
  page,
}) => {
  const modelRequests: Record<string, unknown>[] = [];
  let chats = 0;
  await page.route('**/api/assistant/models', async (route) => {
    const request = route.request().postDataJSON();
    modelRequests.push(request);
    const model = request.cursor ? 'claude-second' : 'claude-first';
    await route.fulfill({
      json: { models: [model], nextCursor: request.cursor ? '' : 'next-page' },
    });
  });
  await page.route('**/api/assistant/chat', async (route) => {
    chats++;
    if (chats === 1) {
      await route.fulfill({
        status: 429,
        json: { detail: { code: 'provider_quota_exceeded', message: 'Quota exhausted' } },
      });
    } else if (chats === 2) {
      await route.fulfill({
        status: 429,
        json: {
          detail: {
            code: 'provider_rate_limit',
            message: 'Too many requests',
            retryAfterSeconds: 12,
          },
        },
      });
    } else if (chats === 4) {
      await route.fulfill({
        status: 404,
        json: {
          detail: { code: 'provider_model_unavailable', message: 'Model unavailable' },
        },
      });
    } else {
      await route.fulfill({
        json: { text: '{"message":"Working model reply.","drawings":[]}' },
      });
    }
  });
  await ready(page);
  const panel = await open(page);
  await panel.getByLabel('API key', { exact: true }).fill('fake-private-key');
  const picker = panel.getByRole('button', { name: /Available models/ });
  await expect(picker).toBeVisible();
  expect(modelRequests).toHaveLength(1);
  expect(chats).toBe(0);
  await panel.getByRole('button', { name: 'Load more models', exact: true }).click();
  await expect(
    panel.getByRole('button', { name: 'Load more models', exact: true }),
  ).toHaveCount(0);
  expect(modelRequests).toHaveLength(2);
  expect(modelRequests[1]!.cursor).toBe('next-page');
  await picker.click();
  await expect(page.getByRole('option')).toHaveCount(2);
  await page.getByRole('button', { name: /Only successfully used models/ }).click();
  await expect(page.getByRole('option')).toHaveCount(0);
  await expect(
    page.getByText('No model has replied successfully in this page session yet.', {
      exact: false,
    }),
  ).toBeVisible();
  await page.getByRole('button', { name: /Only successfully used models/ }).click();
  await page.getByRole('option').filter({ hasText: 'claude-second' }).click();
  const send = async (text: string) => {
    await panel.getByRole('textbox', { name: 'Message AI', exact: true }).fill(text);
    await panel.getByRole('button', { name: 'Send message', exact: true }).click();
  };
  await send('Analyze my workspace');
  await expect(panel.getByRole('alert')).toContainText('API credits or spending quota');
  expect(chats).toBe(1);
  await send('Try after waiting');
  await expect(panel.getByRole('alert').last()).toContainText('Retry after 12s');
  expect(chats).toBe(2);
  await send('Analyze again');
  await expect(panel.getByText('Working model reply.', { exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'AI connection', exact: true }).click();
  await panel.getByRole('button', { name: /Available models/ }).click();
  await page.getByRole('button', { name: /Only successfully used models/ }).click();
  await expect(page.getByRole('option')).toHaveCount(1);
  await expect(page.getByRole('option')).toContainText('claude-second');
  expect(chats).toBe(3);
  expect(modelRequests).toHaveLength(2);
  await page.screenshot({ path: '.cache/assistant-verified-models.png' });
  await page.keyboard.press('Escape');
  await panel.screenshot({ path: '.cache/assistant-quota-and-models.png' });
  await send('Try the same model after its access was revoked');
  await expect(panel.getByRole('alert').last()).toContainText('unavailable to your key');
  await panel.getByRole('button', { name: /Available models/ }).click();
  await expect(page.getByRole('option')).toHaveCount(1);
  await expect(page.getByRole('option')).toContainText('claude-first');
  expect(chats).toBe(4);
  expect(modelRequests).toHaveLength(2);
});

test('changing the chart interval cancels an old proposal instead of applying it to the new context', async ({
  page,
}) => {
  let release: (() => void) | undefined;
  await page.route('**/api/assistant/chat', async (route) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    await route
      .fulfill({
        json: {
          text: JSON.stringify({
            message: 'Old interval result',
            drawings: [{ operation: 'add', type: 'horizontal', price: 2600 }],
          }),
        },
      })
      .catch(() => {});
  });
  await ready(page);
  const panel = await open(page);
  await configure(panel);
  await panel
    .getByRole('textbox', { name: 'Message AI', exact: true })
    .fill('Mark a level on this interval');
  await panel.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(
    panel.getByRole('button', { name: 'Stop AI request', exact: true }),
  ).toBeVisible();
  await expect.poll(() => !!release).toBe(true);
  await page
    .locator('.chart-toolbar .chart-toolbar-timeframe')
    .filter({ hasText: /^1h$/ })
    .click();
  await expect(panel.locator('.assistant-panel__context')).toContainText('1h');
  release!();
  await expect(
    panel.getByRole('button', { name: 'Stop AI request', exact: true }),
  ).toHaveCount(0);
  await expect(panel.getByText('Old interval result')).toHaveCount(0);
  await expect(
    panel.getByRole('button', { name: 'Apply drawings', exact: true }),
  ).toHaveCount(0);
  await expect(page.locator('.workspace-navigation [role="status"]')).toHaveText(
    'Saved to Core',
  );
  const records = await (await page.request.get('/api/workspaces')).json();
  expect(records[0].document.layout.panes[0].drawings).toEqual([]);
});

test('Gemini ICT analysis reports an HTML 524 clearly and only retries on an explicit message', async ({
  page,
}) => {
  const requests: { provider: string; model: string; messages: { content: string }[] }[] =
    [];
  await page.route('**/api/assistant/chat', async (route) => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) {
      await route.fulfill({
        status: 524,
        contentType: 'text/html',
        body: '<html><h1>A timeout occurred</h1></html>',
      });
    } else {
      await route.fulfill({
        json: { text: '{"message":"The ICT analysis response is ready.","drawings":[]}' },
      });
    }
  });
  await ready(page);
  const panel = await open(page);
  await panel.getByRole('button', { name: /Provider/ }).click();
  await page.getByRole('option', { name: 'Gemini', exact: true }).click();
  await configure(panel, 'gemini-3.8-flash');
  const prompt =
    'Phân tích đa khung trong workspace theo ict, vùng canh mua và canh bán ở chart xauusd';
  await panel.getByRole('textbox', { name: 'Message AI', exact: true }).fill(prompt);
  await panel.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText(
    'provider or gateway took too long',
  );
  await expect(panel.getByText('Request failed (524)', { exact: true })).toHaveCount(0);
  await expect(
    panel.getByRole('button', { name: 'Stop AI request', exact: true }),
  ).toHaveCount(0);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ provider: 'gemini', model: 'gemini-3.8-flash' });
  expect(requests[0]!.messages.at(-1)!.content).toBe(prompt);
  const records = await (await page.request.get('/api/workspaces')).json();
  expect(records[0].document.layout.panes[0].drawings).toEqual([]);
  await panel.screenshot({ path: '.cache/assistant-gemini-timeout.png' });
  await panel.getByRole('textbox', { name: 'Message AI', exact: true }).fill(prompt);
  await panel.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(
    panel.getByText('The ICT analysis response is ready.', { exact: true }),
  ).toBeVisible();
  expect(requests).toHaveLength(2);
  expect(requests[1]).toMatchObject({ provider: 'gemini', model: 'gemini-3.8-flash' });
});

test('a slow Gemini response survives the regular API proxy fifteen-second timeout', async ({
  page,
}) => {
  test.setTimeout(40_000);
  let requests = 0;
  await page.route('**/api/assistant/chat', async (route) => {
    requests++;
    await route.continue({
      headers: { ...route.request().headers(), 'x-zonetrading-test': 'slow-assistant' },
    });
  });
  await ready(page);
  const panel = await open(page);
  await panel.getByRole('button', { name: /Provider/ }).click();
  await page.getByRole('option', { name: 'Gemini', exact: true }).click();
  await configure(panel, 'gemini-3.8-flash');
  await panel
    .getByRole('textbox', { name: 'Message AI', exact: true })
    .fill('Analyze multi-timeframe XAUUSD ICT buy and sell zones');
  await panel.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(
    panel.getByText('Slow provider response arrived through the proxy.', { exact: true }),
  ).toBeVisible({ timeout: 25_000 });
  expect(requests).toBe(1);
  await expect(panel.getByRole('alert')).toHaveCount(0);
});

test('Gemini model discovery can recover from provider 503 and wait through a slow tunnel', async ({
  page,
}) => {
  test.setTimeout(45_000);
  let requests = 0;
  await page.route('**/api/assistant/models', async (route) => {
    requests++;
    if (requests === 1) {
      await route.fulfill({
        status: 503,
        json: {
          detail: { code: 'provider_unavailable', message: 'Temporarily unavailable' },
        },
      });

      return;
    }
    await route.continue({
      headers: { ...route.request().headers(), 'x-zonetrading-test': 'slow-models' },
    });
  });
  await ready(page);
  const panel = await open(page);
  await panel.getByRole('button', { name: /Provider/ }).click();
  await page.getByRole('option', { name: 'Gemini', exact: true }).click();
  await panel.getByLabel('API key', { exact: true }).fill('fake-private-key');
  await expect(panel.getByRole('alert')).toContainText('temporarily unavailable');
  expect(requests).toBe(1);
  await panel.getByRole('button', { name: 'Load models', exact: true }).click();
  const picker = panel.getByRole('button', { name: /Available models/ });
  await expect(picker).toContainText('Gemini 3.8 Flash', { timeout: 25_000 });
  await expect(panel.getByRole('alert')).toHaveCount(0);
  expect(requests).toBe(2);
  await panel.screenshot({ path: '.cache/assistant-gemini-models-recovered.png' });
});
