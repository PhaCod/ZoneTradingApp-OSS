import { expect, test } from '@playwright/test';

test.use({ reducedMotion: 'reduce', colorScheme: 'dark' });

test('terminal and chart settings fit dark, light and phone viewports; dialog dragging moves the visible surface', async ({
  page,
}, testInfo) => {
  await page.goto('/chart');
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
  await page.getByRole('button', { name: 'Open chart settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Chart settings', exact: true });
  await expect(dialog).toBeVisible();
  const swatch = dialog.locator('.color-swatch').first();
  const swatchBounds = (await swatch.boundingBox())!;
  expect(swatchBounds.width).toBeGreaterThan(12);
  expect(swatchBounds.height).toBeGreaterThan(12);
  await page.screenshot({ path: testInfo.outputPath('settings-dark.png') });
  const before = (await dialog.boundingBox())!;
  const heading = (await dialog
    .getByRole('heading', { name: 'Chart settings' })
    .boundingBox())!;
  await page.mouse.move(heading.x + 40, heading.y + 8);
  await page.mouse.down();
  await page.mouse.move(heading.x + 80, heading.y + 28, { steps: 5 });
  await page.mouse.up();
  await expect
    .poll(async () => (await dialog.boundingBox())!.x - before.x)
    .toBeGreaterThan(30);
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.getByRole('button', { name: 'Open chart settings', exact: true }).click();
  await page.screenshot({ path: testInfo.outputPath('settings-light.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  const bounds = (await dialog.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(844);
  await dialog.getByRole('tab', { name: 'Price lines', exact: true }).click();
  const rail = (await dialog.getByRole('tablist').boundingBox())!;
  const icon = (await dialog
    .getByRole('tab', { name: 'Price lines', exact: true })
    .locator('svg')
    .boundingBox())!;
  expect(icon.x).toBeGreaterThanOrEqual(rail.x);
  expect(icon.x + icon.width).toBeLessThanOrEqual(rail.x + rail.width);
  await expect(dialog.getByRole('tabpanel')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('settings-phone.png') });
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  ).toBe(true);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole('button', { name: 'Orders', exact: true }).click();
  const ticket = page.getByRole('form', { name: /paper order ticket/ });
  await expect(ticket).toBeVisible();
  await expect(ticket.getByText('Not simulated', { exact: true })).toHaveCount(0);
  await expect(ticket.getByText('Commission / lot / side', { exact: true })).toHaveCount(
    0,
  );
  await expect(ticket.getByText(/ balance$/)).toHaveCount(0);
  await expect(
    ticket.getByText('Simulated orders use live market prices.', { exact: true }),
  ).toHaveCount(0);
  const kinds = ticket.getByRole('group', { name: 'Replay order type' });
  const widths = await kinds
    .getByRole('button')
    .evaluateAll((elements) =>
      elements.map((element) => element.getBoundingClientRect().width),
    );
  expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
  expect(
    (await ticket
      .getByRole('spinbutton', { name: 'Replay stop loss', exact: true })
      .boundingBox())!.height,
  ).toBeGreaterThanOrEqual(32);
  await page.screenshot({ path: '.cache/order-ticket-light.png' });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: '.cache/order-ticket-dark.png' });
});
