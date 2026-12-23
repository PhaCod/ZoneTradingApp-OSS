import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test.use({ reducedMotion: 'reduce', colorScheme: 'dark' });

test('two devices receive active chart changes without opening the workspace menu', async ({
  browser,
  page,
  request,
}) => {
  test.setTimeout(45_000);
  const response = await request.post('/api/auth/register', {
    data: {
      email: `device-${randomUUID()}@example.test`,
      password: 'browser-device-test-1',
    },
  });
  expect(response.ok()).toBe(true);
  const session = await response.json();
  const seed = (value: typeof session) => {
    localStorage.setItem('zonetrading.session', JSON.stringify(value));
    localStorage.setItem('zonetrading.locale', '"en"');
  };
  await page.addInitScript(seed, session);
  await page.goto('/chart');
  await expect(page.locator('.workspace-navigation [role="status"]')).toHaveText(
    'Saved to Core',
  );
  const other = await browser.newContext();
  try {
    await other.addInitScript(seed, session);
    const device = await other.newPage();
    await device.goto('http://127.0.0.1:5174/chart');
    await expect(device.locator('.workspace-navigation [role="status"]')).toHaveText(
      'Saved to Core',
    );
    const chart = device.locator('.chart-pane [role="img"]').first();
    await expect(chart).toHaveAttribute('aria-label', /XAUUSD.*bars/);
    const canvas = chart.locator('canvas').first();
    await canvas.evaluate((node) => {
      node.dataset.instance = 'device-chart';
    });
    await page
      .locator('.chart-navbar')
      .getByRole('button', { name: 'Search symbols', exact: true })
      .click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /EURUSD/ })
      .click();
    await expect(page.locator('.workspace-navigation [role="status"]')).toHaveText(
      'Saved to Core',
    );
    await expect(chart).toHaveAttribute('aria-label', /EURUSD.*bars/, {
      timeout: 12_000,
    });
    await expect(canvas).toHaveAttribute('data-instance', 'device-chart');
    await expect(device.locator('.workspace-navigation [role="status"]')).toHaveText(
      'Saved to Core',
    );
    // The receiving device must retain a quiet saved state on the next poll.
    await device.waitForTimeout(5_500);
    await expect(device.locator('.workspace-navigation [role="status"]')).toHaveText(
      'Saved to Core',
    );
    await expect(chart).toHaveAttribute('aria-label', /EURUSD.*bars/);
    await expect(canvas).toHaveAttribute('data-instance', 'device-chart');
    await page
      .locator('.chart-toolbar')
      .getByRole('button', { name: /Chart layout/ })
      .click();
    await page
      .getByRole('button', { name: 'Two charts side by side', exact: true })
      .click();
    await expect(page.locator('.chart-pane')).toHaveCount(2);
    await expect(page.locator('.workspace-navigation [role="status"]')).toHaveText(
      'Saved to Core',
    );
    await expect(device.locator('.chart-pane')).toHaveCount(2, { timeout: 12_000 });
    await expect(device.locator('.workspace-navigation [role="status"]')).toHaveText(
      'Saved to Core',
    );
  } finally {
    await other.close();
  }
});

test('workspace dialogs have side insets and saved templates can be deleted safely', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('zonetrading.locale', '"en"'));
  await page.goto('/chart');
  await expect(page.locator('.workspace-navigation [role="status"]')).toHaveText(
    'Saved to Core',
  );
  const openMenu = () =>
    page.getByRole('button', { name: 'Workspace menu', exact: true }).click();
  await openMenu();
  await expect(
    page.getByRole('button', { name: 'From previous app', exact: true }),
  ).toHaveCount(0);
  await page.getByRole('button', { name: 'Open layout…', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const assertInset = async (selector: string) => {
    const insets = await dialog.locator(selector).evaluate((node) => {
      const style = getComputedStyle(node);

      return [parseFloat(style.paddingLeft), parseFloat(style.paddingRight)];
    });
    expect(insets.every((inset) => inset >= 8)).toBe(true);
  };
  await assertInset('.layout-library-body');
  await expect(dialog).toHaveCSS('opacity', '1');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await openMenu();
  await page.getByRole('button', { name: 'Save as template…', exact: true }).click();
  await assertInset('.template-save-dialog-body');
  await dialog
    .getByRole('textbox', { name: 'Template name', exact: true })
    .fill('Delete this template');
  await dialog.getByRole('button', { name: 'Save template', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const templates = await (await page.request.get('/api/layout-templates')).json();
  expect(templates).toHaveLength(1);
  await openMenu();
  await page.getByRole('button', { name: 'Saved templates', exact: true }).click();
  await assertInset('.template-library-body');
  await expect(dialog).toHaveCSS('opacity', '1');
  await dialog
    .getByRole('button', { name: 'Delete template: Delete this template', exact: true })
    .click();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(await (await page.request.get('/api/layout-templates')).json()).toHaveLength(1);
  await dialog
    .getByRole('button', { name: 'Delete template: Delete this template', exact: true })
    .click();
  await dialog
    .getByRole('button', { name: 'Confirm template deletion', exact: true })
    .click();
  await expect(dialog.getByText('Delete this template', { exact: true })).toHaveCount(0);
  expect(await (await page.request.get('/api/layout-templates')).json()).toEqual([]);
});

test('a changed template is refreshed and requires confirmation again before deletion', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('zonetrading.locale', '"en"'));
  await page.goto('/chart');
  await expect(page.locator('.workspace-navigation [role="status"]')).toHaveText(
    'Saved to Core',
  );
  const workspaces = await (await page.request.get('/api/workspaces')).json();
  const document = {
    format: 'zonetrading.layout-template',
    version: 1,
    name: 'Original template',
    layout: workspaces[0].document.layout,
  };
  const id = randomUUID();
  const created = await page.request.put(`/api/layout-templates/${id}`, {
    data: { revision: 0, document },
  });
  expect(created.ok()).toBe(true);
  await page.getByRole('button', { name: 'Workspace menu', exact: true }).click();
  await page.getByRole('button', { name: 'Saved templates', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Original template', { exact: true })).toBeVisible();
  const changed = await page.request.put(`/api/layout-templates/${id}`, {
    data: { revision: 1, document: { ...document, name: 'Updated template' } },
  });
  expect(changed.ok()).toBe(true);
  await dialog
    .getByRole('button', { name: 'Delete template: Original template', exact: true })
    .click();
  await dialog
    .getByRole('button', { name: 'Confirm template deletion', exact: true })
    .click();
  await expect(dialog.getByRole('alert')).toContainText('changed on another device');
  await expect(dialog.getByText('Updated template', { exact: true })).toBeVisible();
  await expect(
    dialog.getByRole('button', { name: 'Confirm template deletion', exact: true }),
  ).toHaveCount(0);
  expect(await (await page.request.get('/api/layout-templates')).json()).toHaveLength(1);
});
