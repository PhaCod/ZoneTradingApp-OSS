import { expect, test, type Page } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });

async function openIndicators(page: Page) {
  await page.getByRole('button', { name: 'Indicators', exact: true }).click();
  await expect(
    page.getByRole('textbox', { name: 'Search indicators', exact: true }),
  ).toBeVisible();
}

test('ICT modules have independent instances, scoped settings, visibility and persistence', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/chart');
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
  await openIndicators(page);
  const search = page.getByRole('textbox', { name: 'Search indicators', exact: true });
  await search.fill('ICT Swing Liquidity');
  await page.getByRole('button', { name: 'ICT Swing Liquidity', exact: true }).click();
  await page.getByRole('button', { name: 'ICT Swing Liquidity', exact: true }).click();
  await page
    .getByRole('button', { name: /^Indicator settings(?::|$)/ })
    .first()
    .click();
  const dialog = page.getByRole('dialog', { name: 'ICT Swing Liquidity', exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('BSL', { exact: true })).toBeVisible();
  await expect(dialog.getByText('PDH', { exact: true })).toHaveCount(0);
  await page.emulateMedia({ colorScheme: 'dark' });
  await dialog.screenshot({ path: '.cache/ict-swing-settings-dark.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'light' });
  const bounds = (await dialog.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  const rows = dialog.locator('.ict-line-table__row');
  const firstRow = (await rows.nth(0).boundingBox())!;
  const secondRow = (await rows.nth(1).boundingBox())!;
  expect(firstRow.width).toBeGreaterThan(bounds.width * 0.7);
  expect(secondRow.y).toBeGreaterThanOrEqual(firstRow.y + firstRow.height);
  const fieldBounds = await rows
    .nth(0)
    .locator('td')
    .evaluateAll((fields) =>
      fields.map((field) => {
        const rect = field.getBoundingClientRect();

        return { left: rect.left, right: rect.right };
      }),
    );
  for (const field of fieldBounds) {
    expect(field.left).toBeGreaterThanOrEqual(bounds.x);
    expect(field.right).toBeLessThanOrEqual(bounds.x + bounds.width);
  }
  await dialog.screenshot({ path: '.cache/ict-swing-settings-phone.png' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await dialog.getByRole('tab', { name: 'inputs', exact: true }).click();
  const length = dialog.getByRole('spinbutton', { name: /liqPivotLookback/ });
  await length.fill('7');
  await length.press('Enter');
  await dialog.getByRole('button', { name: 'Close ICT settings', exact: true }).click();
  const saved = async () =>
    (await (await page.request.get('/api/workspaces')).json())[0]?.document?.layout
      ?.panes[0]?.indicators ?? [];
  await expect
    .poll(
      async () =>
        (await saved()).filter(
          (item: { definitionId: string }) => item.definitionId === 'ict.swing',
        ).length,
    )
    .toBe(2);
  await expect
    .poll(async () => (await saved())[0]?.inputs.settings?.inputs?.liqPivotLookback)
    .toBe(7);
  expect((await saved())[1].inputs.settings?.inputs?.liqPivotLookback).not.toBe(7);
  await page.reload();
  await openIndicators(page);
  await expect(
    page.getByRole('switch', { name: 'ICT Swing Liquidity', exact: true }),
  ).toHaveCount(2);
  const first = page
    .getByRole('switch', { name: 'ICT Swing Liquidity', exact: true })
    .first();
  await first.locator('xpath=ancestor::label[1]').click();
  await expect.poll(async () => (await saved())[0].enabled).toBe(false);
  expect((await saved())[1].enabled).toBe(true);
  await page
    .getByRole('button', { name: /^Remove indicator(?::|$)/ })
    .first()
    .click();
  await expect.poll(async () => (await saved()).length).toBe(1);
  expect(errors).toEqual([]);
});

test('an existing ICT bundle upgrades once without losing its settings or source', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/chart');
  const saved = async () => (await (await page.request.get('/api/workspaces')).json())[0];
  await expect.poll(async () => Boolean(await saved())).toBe(true);
  await page.goto('about:blank');
  const record = await saved();
  const original = {
    id: crypto.randomUUID(),
    definitionId: 'legacy.ICT',
    version: 1,
    enabled: true,
    inputs: {
      settings: { inputs: { liqPivotLookback: 17, showSmt: false, enableFvgVp: false } },
    },
    style: {},
    extensions: {},
  };
  record.document.layout.panes[0].indicators = [original];
  const write = await page.request.put(`/api/workspaces/${record.id}`, {
    data: { revision: record.revision, document: record.document },
  });
  expect(write.ok()).toBe(true);
  await page.goto('/chart');
  await expect
    .poll(async () => (await saved()).document.layout.panes[0].indicators.length)
    .toBe(18);
  const pane = (await saved()).document.layout.panes[0];
  expect(pane.extensions.ictBundleSources).toEqual([original]);
  expect(
    pane.indicators.find(
      (item: { definitionId: string }) => item.definitionId === 'ict.swing',
    ).inputs.settings.inputs.liqPivotLookback,
  ).toBe(17);
  expect(
    pane.indicators.find(
      (item: { definitionId: string }) => item.definitionId === 'ict.smt',
    ).enabled,
  ).toBe(false);
  await page.reload();
  await openIndicators(page);
  await expect(page.getByRole('switch')).toHaveCount(18);
  expect((await saved()).document.layout.panes[0].indicators).toEqual(pane.indicators);
  expect(errors).toEqual([]);
});
