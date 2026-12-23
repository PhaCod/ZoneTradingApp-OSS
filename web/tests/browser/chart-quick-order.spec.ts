import { expect, test } from '@playwright/test';

test.use({ reducedMotion: 'reduce', colorScheme: 'dark' });

// Paper fixture only: quick orders go through the ticket's paper review dialog.
test('price-scale plus and right-click place pending orders with the ticket lots', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/chart');
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
  await page.getByRole('button', { name: 'Orders', exact: true }).click();
  const ticket = page.getByRole('form', {
    name: 'XAUUSD paper order ticket',
    exact: true,
  });
  await ticket
    .getByRole('spinbutton', { name: 'XAUUSD replay volume', exact: true })
    .fill('0.2');

  const canvas = page.locator('.chart-pane canvas').first();
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.85);
  const plus = page.getByTestId('price-scale-quick-add');
  await expect(plus).toBeVisible();
  // Wheel over "+" still zooms the chart beneath it.
  const plusBox = (await plus.boundingBox())!;
  await page.mouse.move(plusBox.x + plusBox.width / 2, plusBox.y + plusBox.height / 2);
  await page.waitForTimeout(100);
  // Hovering "+" keeps the crosshair price label on the scale beside it.
  const pane = (await page.locator('.chart-pane').first().boundingBox())!;
  const labelClip = {
    x: plusBox.x + plusBox.width + 2,
    y: plusBox.y,
    width: Math.max(8, pane.x + pane.width - plusBox.x - plusBox.width - 6),
    height: plusBox.height,
  };
  const withLabel = await page.screenshot({ clip: labelClip });
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.3);
  await page.mouse.move(pane.x + pane.width + 40, pane.y + pane.height / 2);
  await expect
    .poll(async () => (await page.screenshot({ clip: labelClip })).equals(withLabel))
    .toBe(false);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.85);
  await expect(plus).toBeVisible();
  await page.mouse.move(plusBox.x + plusBox.width / 2, plusBox.y + plusBox.height / 2);
  await expect
    .poll(async () => (await page.screenshot({ clip: labelClip })).equals(withLabel))
    .toBe(true);
  const before = await canvas.screenshot();
  await page.mouse.wheel(0, -600);
  await expect.poll(async () => (await canvas.screenshot()).equals(before)).toBe(false);
  await expect(plus).toBeVisible();
  await plus.click();
  await expect(page.getByRole('button', { name: 'Reset chart view' })).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: /^Add alert on XAUUSD at / }),
  ).toBeVisible();
  await page.getByRole('button', { name: /^Buy limit 0\.2 XAUUSD @ / }).click();
  await page
    .getByRole('dialog', { name: 'Confirm paper order' })
    .getByRole('button', { name: 'Place paper order' })
    .click();
  const orders = async () =>
    (await (await page.request.get('/api/trading/state')).json()).orders as Array<{
      side: string;
      type?: string;
      kind?: string;
      quantity: number;
    }>;
  await expect.poll(async () => (await orders()).length).toBe(1);
  expect((await orders())[0]).toMatchObject({ side: 'BUY', quantity: 0.2 });

  await expect(page.getByRole('dialog', { name: 'Confirm paper order' })).toBeHidden();
  // The closing review dialog briefly keeps the page modal; retry the right-click.
  await expect(async () => {
    await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.15, {
      button: 'right',
    });
    await expect(page.getByRole('button', { name: 'Reset chart view' })).toBeVisible({
      timeout: 500,
    });
  }).toPass();
  await page.getByRole('button', { name: /^Sell limit 0\.2 XAUUSD @ / }).click();
  await page
    .getByRole('dialog', { name: 'Confirm paper order' })
    .getByRole('button', { name: 'Place paper order' })
    .click();
  await expect.poll(async () => (await orders()).length).toBe(2);
  expect(errors).toEqual([]);
});
