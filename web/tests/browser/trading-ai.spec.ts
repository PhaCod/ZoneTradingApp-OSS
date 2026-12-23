import { expect, test, type Page } from '@playwright/test';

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

async function open(page: Page) {
  await page
    .locator('.chart-toolbar')
    .getByRole('button', { name: 'Zone AI', exact: true })
    .click();

  return page.getByRole('region', { name: 'Zone AI', exact: true });
}

test('default primary tab degrades gracefully without Groq and personal providers remain available', async ({
  page,
}) => {
  await page.route('**/api/trading-ai/status', (route) =>
    route.fulfill({ json: { configured: false, model: 'openai/gpt-oss-120b' } }),
  );
  await ready(page);
  const shell = await open(page);
  const activePane = shell.locator('.assistant-shell__pane:not([hidden])');
  await expect(activePane.locator('.assistant-panel__header')).toHaveCSS(
    'min-height',
    '34px',
  );
  await expect(activePane.locator('.assistant-panel__context p')).toHaveCount(0);
  await expect(shell.getByRole('tab', { name: 'ZoneTrading AI', exact: true })).toHaveCSS(
    'height',
    '33px',
  );
  const tabList = await shell
    .locator('.assistant-shell__tabs [role="tablist"]')
    .boundingBox();
  const tradingTab = await shell
    .getByRole('tab', { name: 'ZoneTrading AI', exact: true })
    .boundingBox();
  const personalTab = await shell
    .getByRole('tab', { name: 'Personal AI', exact: true })
    .boundingBox();
  expect(tabList).not.toBeNull();
  expect(tradingTab).not.toBeNull();
  expect(personalTab).not.toBeNull();
  expect(Math.abs(tradingTab!.width - personalTab!.width)).toBeLessThan(1);
  expect(tradingTab!.width + personalTab!.width + 4).toBeCloseTo(tabList!.width, 0);
  await expect(
    activePane.getByText('Chart/code is sent to AI only when you submit.', {
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(
    activePane.getByText(/Local OpenMobius knowledge|Kiến thức OpenMobius cục bộ/),
  ).toHaveCount(0);
  await expect(
    activePane.getByText(/All charts inform|Changes apply to the selected chart/),
  ).toHaveCount(0);
  await expect(
    shell.getByRole('tab', { name: 'ZoneTrading AI', exact: true }),
  ).toHaveAttribute('aria-selected', 'true');
  await expect(shell.getByText(/is not ready/)).toBeVisible();
  await shell.getByRole('textbox', { name: 'Message AI', exact: true }).fill('Hello');
  await expect(
    shell.getByRole('button', { name: 'Send message', exact: true }),
  ).toBeDisabled();
  await shell.getByRole('tab', { name: 'Personal AI', exact: true }).click();
  await expect(shell.getByLabel('API key', { exact: true })).toBeVisible();
  await shell.getByRole('button', { name: /Provider/ }).click();
  for (const provider of ['Claude', 'Gemini', 'OpenAI']) {
    await expect(page.getByRole('option', { name: provider, exact: true })).toBeVisible();
  }
});

test('primary chat uses all panes, preserves independent tabs, citations, history and regeneration', async ({
  page,
}) => {
  const requests: {
    messages: { role: string; content: string }[];
    context: { workspace: { panes: { timeframe: string; candles: unknown[] }[] } };
  }[] = [];
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/api/trading-ai/status', (route) =>
    route.fulfill({ json: { configured: true, model: 'openai/gpt-oss-120b' } }),
  );
  await page.route('**/api/trading-ai/chat', (route) => {
    requests.push(route.request().postDataJSON());
    const text = JSON.stringify({
      message: `**Workspace evidence**\n\n- Four timeframes [1]\n\nReply ${requests.length}`,
      drawings: [],
      pine: null,
    });
    const events = [
      {
        type: 'context',
        sources: [
          {
            id: 'ict-fvg',
            title: 'Fair Value Gap',
            school: 'ICT',
            url: 'https://github.com/MobiusQuant/OpenMobius-skill/blob/pinned/knowledge_base/concepts/fvg.json',
          },
        ],
      },
      { type: 'delta', text: text.slice(0, 35) },
      { type: 'delta', text: text.slice(35) },
      { type: 'done', text },
    ];

    return route.fulfill({
      contentType: 'text/event-stream',
      body: events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''),
    });
  });
  await ready(page);
  const [record] = await (await page.request.get('/api/workspaces')).json();
  record.document.layout.arrangement = '4';
  const base = record.document.layout.panes[0];
  record.document.layout.panes = ['1m', '15m', '1h', '4h'].map((timeframe, index) => ({
    ...base,
    id: index ? `trading-ai-${index}` : base.id,
    timeframe,
  }));
  expect(
    (
      await page.request.put(`/api/workspaces/${record.id}`, {
        data: { revision: record.revision, document: record.document },
      })
    ).ok(),
  ).toBe(true);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  for (const chart of await page.locator('.chart-pane [role="img"]').all()) {
    await expect(chart).toHaveAttribute('aria-label', /[1-9]\d* bars/);
  }
  const shell = await open(page);
  await shell
    .getByRole('textbox', { name: 'Message AI', exact: true })
    .fill('Analyze ICT across my workspace');
  await shell.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(shell.getByText('Reply 1', { exact: true })).toBeVisible();
  expect(requests[0]!.context.workspace.panes.map((pane) => pane.timeframe)).toEqual([
    '1m',
    '15m',
    '1h',
    '4h',
  ]);
  expect(
    requests[0]!.context.workspace.panes.every((pane) => pane.candles.length > 0),
  ).toBe(true);
  expect(Object.keys(requests[0]!).sort()).toEqual(['context', 'messages']);
  await shell.getByText('Knowledge sources · 1', { exact: true }).click();
  await expect(shell.getByRole('link', { name: /Fair Value Gap/ })).toBeVisible();
  await shell.getByRole('tab', { name: 'Personal AI', exact: true }).click();
  await expect(shell.getByText('Reply 1', { exact: true })).not.toBeVisible();
  await shell
    .getByRole('textbox', { name: 'Message AI', exact: true })
    .fill('Personal draft');
  await shell.getByRole('tab', { name: 'ZoneTrading AI', exact: true }).click();
  await expect(shell.getByText('Reply 1', { exact: true })).toBeVisible();
  await shell
    .getByRole('textbox', { name: 'Message AI', exact: true })
    .fill('What invalidates it?');
  await shell.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(shell.getByText('Reply 2', { exact: true })).toBeVisible();
  expect(requests[1]!.messages).toHaveLength(3);
  expect(JSON.parse(requests[1]!.messages[1]!.content).message).toContain('Reply 1');
  expect(requests[1]!.messages[2]!.content).toBe('What invalidates it?');
  await shell.getByRole('button', { name: 'Regenerate response', exact: true }).click();
  await expect(shell.getByText('Reply 3', { exact: true })).toBeVisible();
  await expect(shell.getByText('Reply 2', { exact: true })).toHaveCount(0);
  await shell.getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect(shell.getByText('Reply 3', { exact: true })).toHaveCount(0);
  await shell.getByRole('button', { name: 'Conversation history', exact: true }).click();
  await page
    .getByRole('button', { name: 'Analyze ICT across my workspace', exact: true })
    .click();
  await expect(shell.getByText('Reply 3', { exact: true })).toBeVisible();
  await shell.getByRole('tab', { name: 'Personal AI', exact: true }).click();
  await expect(
    shell.getByRole('textbox', { name: 'Message AI', exact: true }),
  ).toHaveValue('Personal draft');
  await shell.getByRole('tab', { name: 'ZoneTrading AI', exact: true }).click();
  await shell.screenshot({ path: '.cache/trading-ai-dark.png' });
  await page.emulateMedia({ colorScheme: 'light' });
  await shell.screenshot({ path: '.cache/trading-ai-light.png' });
  await page.setViewportSize({ width: 390, height: 720 });
  const bounds = (await shell.boundingBox())!;
  const send = (await shell
    .getByRole('button', { name: 'Send message', exact: true })
    .boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  expect(send.y + send.height).toBeLessThanOrEqual(bounds.y + bounds.height);
  await shell.screenshot({ path: '.cache/trading-ai-phone.png' });
  await shell.getByRole('button', { name: 'Close AI assistant', exact: true }).click();
  const reopened = await open(page);
  await expect(reopened.getByText('Reply 3', { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('applies candle-supported drawings and blocks incorrect points', async ({
  page,
}) => {
  type AnchorRequest = {
    context: {
      targetPaneId: string;
      workspace: {
        panes: {
          paneId: string;
          candles: { time: number; low: number; high: number }[];
        }[];
      };
    };
  };
  let responseIndex = 0;
  await page.route('**/api/trading-ai/status', (route) =>
    route.fulfill({ json: { configured: true, model: 'openai/gpt-oss-120b' } }),
  );
  await page.route('**/api/trading-ai/chat', async (route) => {
    const request = route.request().postDataJSON() as AnchorRequest;
    const pane = request.context.workspace.panes.find(
      (item) => item.paneId === request.context.targetPaneId,
    );
    if (!pane || pane.candles.length < 2) {
      throw new Error('Expected captured target-pane candles for drawing anchors');
    }
    const first = pane.candles[0]!;
    const last = pane.candles[pane.candles.length - 1]!;
    const invalidAnchor = responseIndex++ > 0;
    const text = JSON.stringify({
      message: invalidAnchor
        ? 'A point outside the candle data.'
        : 'An anchored trendline.',
      drawings: [
        {
          operation: 'add',
          type: 'trendline',
          price: first.low,
          price2: last.high,
          time: first.time + (invalidAnchor ? 0.5 : 0),
          time2: last.time,
          text: 'Evidence trend',
        },
      ],
      pine: null,
    });

    await route.fulfill({
      contentType: 'text/event-stream',
      body: `data: ${JSON.stringify({ type: 'done', text })}\n\n`,
    });
  });
  await ready(page);
  const shell = await open(page);
  await shell
    .getByRole('textbox', { name: 'Message AI', exact: true })
    .fill('Mark a trend');
  await shell.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(shell.getByText('An anchored trendline.', { exact: true })).toBeVisible();
  await shell.getByRole('button', { name: 'Apply drawings', exact: true }).click();
  await expect(shell.getByRole('button', { name: 'Applied', exact: true })).toBeVisible();

  await shell
    .getByRole('textbox', { name: 'Message AI', exact: true })
    .fill('Mark another trend');
  await shell.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(
    shell.getByText('A point outside the candle data.', { exact: true }),
  ).toBeVisible();
  await shell.getByRole('button', { name: 'Apply drawings', exact: true }).click();
  await expect(shell.getByRole('alert')).toContainText(
    'does not match the selected candle data',
  );
  await expect(
    shell.getByRole('button', { name: 'Apply drawings', exact: true }),
  ).toBeEnabled();
});

test('stopping primary generation clears pending state without applying anything', async ({
  page,
}) => {
  await page.route('**/api/trading-ai/status', (route) =>
    route.fulfill({ json: { configured: true, model: 'openai/gpt-oss-120b' } }),
  );
  let finish!: () => void;
  await page.route('**/api/trading-ai/chat', async (route) => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    await route.fulfill({ contentType: 'text/event-stream', body: '' }).catch(() => {});
  });
  await ready(page);
  const shell = await open(page);
  await shell
    .getByRole('textbox', { name: 'Message AI', exact: true })
    .fill('Analyze ICT');
  await shell.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect.poll(() => typeof finish).toBe('function');
  await shell.getByRole('button', { name: 'Stop AI request', exact: true }).click();
  finish();
  await expect(
    shell.getByRole('button', { name: 'Send message', exact: true }),
  ).toBeVisible();
  await expect(shell.getByRole('alert')).toHaveCount(0);
  await expect(
    shell.getByRole('button', { name: 'Apply drawings', exact: true }),
  ).toHaveCount(0);
});
