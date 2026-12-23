import { expect, test } from '@playwright/test';
import { writeFile } from 'node:fs/promises';

test('replay stays usable across a playback history boundary and timeframe change', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  let historyPages = 0;
  let timeframePages = 0;
  const fractionalRequests: string[] = [];
  const responseFailures: Array<{ path: string; status: number }> = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (!/candles|replay-tick/.test(url.pathname)) {
      return;
    }
    if (url.pathname.includes('/candles/') && url.searchParams.has('from')) {
      historyPages++;
      if (url.searchParams.get('timeframe') === '1m') {
        timeframePages++;
      }
    }
    for (const key of ['at', 'start', 'end', 'from', 'to']) {
      const value = url.searchParams.get(key);
      if (value != null && !Number.isSafeInteger(Number(value))) {
        fractionalRequests.push(`${url.pathname}: ${key}`);
      }
    }
  });
  const failures: Array<{ path: string; status: number; body: unknown }> = [];
  page.on('pageerror', (error) => pageErrors.push(error.stack ?? error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push(message.text().replace(/access_token=[^\s"]+/g, '[redacted]'));
    }
  });
  page.on('response', async (response) => {
    const url = new URL(response.url());
    if (response.status() >= 400) {
      responseFailures.push({ path: url.pathname, status: response.status() });
    }
    if (response.status() >= 400 && /candles|replay-tick/.test(url.pathname)) {
      failures.push({
        path: url.pathname + url.search,
        status: response.status(),
        body: await response.json().catch(() => null),
      });
    }
  });
  try {
    // The paper fixture has no guest-access route; keep capability checks local.
    await page.route('**/api/auth/access', (route) =>
      route.fulfill({
        json: { authenticated: false, liveTrading: false, mt5Data: true },
      }),
    );
    // An empty recorded window must use real adjacent-tick navigation, not interpolation.
    await page.route('**/api/mt5/replay-ticks/**', (route) =>
      route.fulfill({ json: { ticks: [] } }),
    );
    // RAF timestamps and performance.now can have different sub-millisecond precision.
    await page.addInitScript(() => {
      const now = performance.now.bind(performance);
      Object.defineProperty(performance, 'now', { value: () => now() + 0.0001234 });
    });
    await page.goto('/chart');
    const chart = page.locator('.chart-pane [role="img"]').first();
    await expect(chart).toHaveAttribute('aria-label', /[1-9]\d* bars/);
    await page
      .locator('.chart-toolbar')
      .getByRole('button', { name: 'Replay', exact: true })
      .click();
    await page.getByRole('button', { name: 'Replay start date', exact: true }).click();
    await page
      .getByRole('textbox', { name: 'Start date', exact: true })
      .fill('15/03/2023');
    await page.getByRole('textbox', { name: 'Start hour', exact: true }).fill('10');
    await page.getByRole('textbox', { name: 'Start minute', exact: true }).fill('00');
    await page.getByRole('button', { name: 'Go to replay date', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Next step', exact: true }),
    ).toBeEnabled();
    for (let step = 0; step < 3; step++) {
      await page.getByRole('button', { name: 'Next step', exact: true }).click();
    }
    await page.getByRole('button', { name: 'Play replay', exact: true }).click();
    await page.waitForTimeout(750);
    await page.getByRole('button', { name: 'Pause replay', exact: true }).click();
    await page.getByRole('button', { name: /Replay step$/ }).click();
    await page.getByRole('option', { name: 'Tick', exact: true }).click();
    await page.getByRole('button', { name: 'Next step', exact: true }).click();
    await page.waitForTimeout(1500);
    const plot = (await page.locator('.chart-pane canvas').first().boundingBox())!;
    await page.mouse.move(plot.x + plot.width * 0.6, plot.y + plot.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(plot.x + plot.width * 0.4, plot.y + plot.height * 0.5, {
      steps: 8,
    });
    await page.mouse.up();
    await page.route(
      /\/api\/market\/candles\/[^?]+\?(?=.*timeframe=1m)(?=.*from=)/,
      async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 400));
        await route.continue();
      },
    );
    await page
      .locator('.chart-toolbar')
      .getByRole('button', { name: '1m', exact: true })
      .click();
    await expect.poll(() => historyPages).toBeGreaterThan(0);
    await expect.poll(() => timeframePages).toBeGreaterThan(0);
    await expect(chart).toHaveAttribute('aria-label', /1m chart, [1-9]\d* bars/);
    const scrubber = page.locator('.local-replay-scrubber');
    const geometry = await scrubber.evaluate((row) => {
      const bounds = row.getBoundingClientRect();
      const track = row.querySelector('.slider__track')!.getBoundingClientRect();
      const thumb = row.querySelector('.slider__thumb')!.getBoundingClientRect();

      return {
        trackHeight: track.height,
        thumbHeight: thumb.height,
        trackOffset: Math.abs(track.y + track.height / 2 - bounds.y - bounds.height / 2),
        thumbOffset: Math.abs(thumb.y + thumb.height / 2 - track.y - track.height / 2),
      };
    });
    expect(geometry.trackHeight).toBeLessThanOrEqual(4);
    expect(geometry.thumbHeight).toBeLessThanOrEqual(12);
    expect(geometry.trackOffset).toBeLessThanOrEqual(1);
    expect(geometry.thumbOffset).toBeLessThanOrEqual(1);
    await scrubber.screenshot({ path: testInfo.outputPath('replay-scrubber.png') });
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(fractionalRequests).toEqual([]);
    expect(failures).toEqual([]);
    await expect(page.getByText(/\[object Object\]/)).toHaveCount(0);
    await page.getByRole('button', { name: 'Exit replay', exact: true }).click();
    await expect(chart).toHaveAttribute('aria-label', /[1-9]\d* bars/);
    await expect(
      page.locator('.chart-toolbar').getByRole('button', { name: 'Replay', exact: true }),
    ).toHaveAttribute('aria-pressed', 'false');
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally {
    const diagnostics = testInfo.outputPath('replay-diagnostics.json');
    await writeFile(
      diagnostics,
      JSON.stringify({ pageErrors, consoleErrors, failures, responseFailures }, null, 2),
    );
    await testInfo.attach('replay-diagnostics', {
      path: diagnostics,
      contentType: 'application/json',
    });
  }
});
