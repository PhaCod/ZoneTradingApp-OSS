import { expect, test } from '@playwright/test';

test.use({ reducedMotion: 'reduce', colorScheme: 'dark' });

test('market depth retries an unavailable feed and news uses the calendar endpoint', async ({
  page,
}) => {
  let failDepth = true;
  await page.route('**/api/mt5/depth/**', async (route) => {
    if (failDepth) {
      await route.fulfill({ status: 503, json: { detail: 'Unavailable' } });
    } else {
      await route.continue();
    }
  });
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await page.getByRole('button', { name: 'DOM', exact: true }).click();
  await expect(
    page.getByText('Market depth is unavailable.', { exact: true }),
  ).toBeVisible();
  failDepth = false;
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(
    page.getByRole('columnheader', { name: 'Bid size', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('cell', { name: '2601', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'News', exact: true }).click();
  await expect(page.getByText('US CPI', { exact: true })).toBeVisible();
});

test('journal CRUD persists in Core and remains isolated from another guest', async ({
  page,
  browser,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await page.getByRole('tab', { name: 'Journal', exact: true }).click();
  await page.getByRole('button', { name: 'New journal entry', exact: true }).click();
  const form = page.getByRole('form', { name: 'Journal entry', exact: true });
  await form.getByRole('textbox', { name: 'Journal symbol', exact: true }).fill('XAUUSD');
  await form
    .getByRole('textbox', { name: 'Journal notes', exact: true })
    .fill('Wait for the confirmed breakout.');
  await form
    .getByRole('textbox', { name: 'Journal tags', exact: true })
    .fill('breakout, patience');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Save entry', exact: true })
    .click();
  await expect(page.locator('.terminal-journal')).toContainText(
    'Wait for the confirmed breakout.',
  );
  await page.reload();
  await page.getByRole('tab', { name: 'Journal', exact: true }).click();
  await expect(page.locator('.terminal-journal')).toContainText(
    'Wait for the confirmed breakout.',
  );
  const state = await (await page.request.get('/api/trading/state')).json();
  const journalPath = `/api/trading/journal?accountId=${state.account.login}`;
  const stored = await (await page.request.get(journalPath)).json();
  expect(stored.entries).toHaveLength(1);
  const other = await browser.newContext();
  const isolated = await (
    await other.request.get(`http://127.0.0.1:5174${journalPath}`)
  ).json();
  expect(isolated.entries).toHaveLength(0);
  await other.close();
  await page
    .locator('.terminal-journal')
    .getByRole('button', { name: 'Edit journal entry', exact: true })
    .click();
  await form
    .getByRole('textbox', { name: 'Journal notes', exact: true })
    .fill('Review: keep the original stop.');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Update', exact: true })
    .click();
  await expect(page.locator('.terminal-journal')).toContainText(
    'Review: keep the original stop.',
  );
  await page
    .locator('.terminal-journal')
    .getByRole('button', { name: 'Delete journal entry', exact: true })
    .click();
  await expect(page.locator('.terminal-journal')).toContainText('No journal entries yet');
  expect(errors).toEqual([]);
});

test('bar replay supports selecting a start, stepping, playback and exit', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/chart');
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
  await page
    .locator('.chart-toolbar')
    .getByRole('button', { name: 'Replay', exact: true })
    .click();
  await page.getByRole('button', { name: 'Replay start date', exact: true }).click();
  await page.getByRole('textbox', { name: 'Start date', exact: true }).fill('20/11/2026');
  await page.getByRole('textbox', { name: 'Start hour', exact: true }).fill('10');
  await page.getByRole('textbox', { name: 'Start minute', exact: true }).fill('00');
  await page.getByRole('button', { name: 'Go to replay date', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Next step', exact: true }),
  ).toBeEnabled();
  await page.getByRole('button', { name: 'Next step', exact: true }).click();
  await page.getByRole('button', { name: 'Play replay', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Pause replay', exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Pause replay', exact: true }).click();
  await page.getByRole('button', { name: 'Exit replay', exact: true }).click();
  await expect(
    page.locator('.chart-toolbar').getByRole('button', { name: 'Replay', exact: true }),
  ).toHaveAttribute('aria-pressed', 'false');
  expect(errors).toEqual([]);
});
