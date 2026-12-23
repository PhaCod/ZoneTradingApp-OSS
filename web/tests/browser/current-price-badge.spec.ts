import { expect, test } from '@playwright/test';

test.use({ reducedMotion: 'reduce', colorScheme: 'dark' });

test('long candle countdown fits without overwriting price label preferences', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.clock.setFixedTime(new Date('2026-11-20T18:00:00Z'));
  await page.goto('/chart');
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
  await page
    .locator('.chart-toolbar')
    .getByRole('button', { name: '1d', exact: true })
    .click();
  const badge = page
    .locator('.chart-pane .absolute.z-10.overflow-hidden.text-center.font-mono')
    .first();
  await expect(badge.locator('span').nth(1)).toHaveText(/^\d+:\d{2}:\d{2}$/);
  const initialOrder = await badge.locator('span').evaluateAll((spans) =>
    spans.map((span) => ({
      left: span.getBoundingClientRect().left,
      right: span.getBoundingClientRect().right,
    })),
  );
  expect(initialOrder[1]!.right).toBeLessThanOrEqual(initialOrder[0]!.left);
  const openSettings = async () => {
    await page.getByRole('button', { name: 'Open chart settings', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Chart settings', exact: true });
    await dialog.getByRole('tab', { name: 'Price lines', exact: true }).click();

    return dialog;
  };
  const settings = [
    ['Price label width', '64'],
    ['Price label text size', '18'],
    ['Countdown text size', '24'],
    ['Countdown top padding', '8'],
    ['Price / countdown gap', '12'],
    ['Left padding', '10'],
    ['Right padding', '14'],
    ['Vertical padding', '3'],
    ['Right margin', '7'],
  ] as const;
  let dialog = await openSettings();
  const position = dialog.getByRole('button', { name: /Countdown position$/ });
  await expect(position).toContainText('Left');
  // Explicit right-hand placement remains available and survives reload.
  await position.click();
  await page.getByRole('option', { name: 'Right', exact: true }).click();
  for (const [name, value] of settings) {
    await dialog.getByRole('spinbutton', { name, exact: true }).fill(value);
  }
  await dialog.getByRole('button', { name: 'Close chart settings', exact: true }).click();
  await expect(badge.locator('span').nth(1)).toHaveText(/^\d+:\d{2}:\d{2}$/);
  const verifyFit = async () => {
    const layout = await badge.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const spans = [...element.querySelectorAll('span')].map((span) => {
        const range = document.createRange();
        range.selectNodeContents(span);
        const text = range.getBoundingClientRect();

        return {
          left: text.left - bounds.left,
          right: bounds.right - text.right,
          top: text.top - bounds.top,
          bottom: bounds.bottom - text.bottom,
          fontSize: getComputedStyle(span).fontSize,
        };
      });

      return { width: bounds.width, spans };
    });
    expect(layout.width).toBeGreaterThanOrEqual(64);
    expect(layout.spans.map((span) => span.fontSize)).toEqual(['18px', '24px']);
    expect(
      layout.spans[1]!.left - (layout.width - layout.spans[0]!.right),
    ).toBeGreaterThanOrEqual(12);
    for (const text of layout.spans) {
      expect(text.left).toBeGreaterThanOrEqual(-1);
      expect(text.right).toBeGreaterThanOrEqual(-1);
      expect(text.top).toBeGreaterThanOrEqual(-1);
      expect(text.bottom).toBeGreaterThanOrEqual(-1);
    }
  };
  await verifyFit();
  await badge.screenshot({ path: testInfo.outputPath('price-countdown.png') });
  await page.reload();
  await expect(badge.locator('span').nth(1)).toHaveText(/^\d+:\d{2}:\d{2}$/);
  await verifyFit();
  dialog = await openSettings();
  await expect(dialog.getByRole('button', { name: /Countdown position$/ })).toContainText(
    'Right',
  );
  for (const [name, value] of settings) {
    await expect(dialog.getByRole('spinbutton', { name, exact: true })).toHaveValue(
      value,
    );
  }
  expect(errors).toEqual([]);
});
