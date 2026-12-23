import { expect, test } from '@playwright/test';

test.use({ reducedMotion: 'reduce', colorScheme: 'dark' });

test('paper trade levels support chart dragging, TP allocation and partial close', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await page.getByRole('button', { name: 'Orders', exact: true }).click();
  const ticket = page.getByRole('form', {
    name: 'XAUUSD paper order ticket',
    exact: true,
  });
  await ticket
    .getByRole('spinbutton', { name: 'XAUUSD replay volume', exact: true })
    .fill('0.1');
  await ticket
    .getByRole('spinbutton', { name: 'Replay stop loss', exact: true })
    .fill('2595');
  await ticket
    .getByRole('spinbutton', { name: 'Replay take profit', exact: true })
    .fill('2615');
  await ticket.getByRole('button', { name: 'Paper buy XAUUSD', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Confirm paper order' })
    .getByRole('button', { name: 'Place paper order' })
    .click();
  const read = async () =>
    (await (await page.request.get('/api/trading/state')).json()).positions[0];
  const handle = page.getByRole('button', { name: 'Drag paper stopLoss 1', exact: true });
  await expect(handle).toBeVisible();
  const bounds = (await handle.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y - 14, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await read()).stopLoss).toBeGreaterThan(2595);
  const stop = (await read()).stopLoss;
  await page
    .getByRole('button', { name: 'Paper TP settings 1 final', exact: true })
    .click();
  await page
    .getByRole('spinbutton', { name: 'TP target price', exact: true })
    .fill('2610');
  await page.getByRole('spinbutton', { name: 'TP close amount', exact: true }).fill('50');
  await page.getByRole('button', { name: 'Save TP', exact: true }).click();
  await expect
    .poll(async () => (await read()).partialTakeProfits?.[0]?.quantity)
    .toBe(0.05);
  await page.reload();
  await expect(
    page.getByRole('button', { name: 'Modify paper position 1', exact: true }),
  ).toBeVisible();
  expect((await read()).stopLoss).toBe(stop);
  await page.getByRole('button', { name: 'Partial close paper 1', exact: true }).click();
  await page.getByRole('button', { name: 'Close 0.05 lots', exact: true }).click();
  await expect.poll(async () => (await read()).quantity).toBe(0.05);
  const history = await (await page.request.get('/api/trading/history')).json();
  expect(history).toHaveLength(1);
  expect(history[0].isPartialClose).toBe(true);
  expect(errors).toEqual([]);
});
