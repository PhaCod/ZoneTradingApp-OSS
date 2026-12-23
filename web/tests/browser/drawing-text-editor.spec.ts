import { expect, test, type Page } from '@playwright/test';

test.use({ reducedMotion: 'reduce', colorScheme: 'dark' });

async function openChart(page: Page) {
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await expect(page.locator('.workspace-navigation [role="status"]')).toHaveText(
    'Saved to Core',
  );
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
}

async function armText(page: Page) {
  await page
    .locator('.drawing-toolbar')
    .getByRole('button', { name: 'Annotation', exact: true })
    .click();
  await page.getByRole('menuitemradio', { name: 'Text', exact: true }).click();
}

test('text is typed in place, edited on double-click and dropped when empty', async ({
  page,
}) => {
  await openChart(page);
  const chart = (await page.locator('.chart-pane canvas').first().boundingBox())!;
  const at = { x: chart.x + chart.width * 0.4, y: chart.y + chart.height * 0.35 };

  await armText(page);
  await page.mouse.click(at.x, at.y);
  const editor = page.locator('.drawing-text-editor textarea');
  await expect(editor).toBeFocused();
  await expect(editor).toHaveAttribute('placeholder', 'Type text…');
  // The field opens at the click point, not centred on it.
  const opened = (await editor.boundingBox())!;
  expect(Math.abs(opened.x - at.x)).toBeLessThan(3);
  expect(Math.abs(opened.y - at.y)).toBeLessThan(3);

  await page.keyboard.type('Liquidity');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('sweep');
  // Typing never reaches chart shortcuts.
  await page.keyboard.press('Delete');
  await page.keyboard.press('Enter');
  await expect(editor).toHaveCount(0);
  await page.screenshot({ path: '.cache/drawing-text.png' });

  // Double-click edits the same text in place.
  await page.mouse.dblclick(at.x + 12, at.y + 10);
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue('Liquidity\nsweep');
  await page.keyboard.type('Edited');
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  await page.mouse.dblclick(at.x + 12, at.y + 10);
  await expect(editor).toHaveValue('Liquidity\nsweep');
  await page.keyboard.press('Escape');

  // A placed text that is never typed is not kept.
  await armText(page);
  await page.mouse.click(chart.x + chart.width * 0.6, chart.y + chart.height * 0.6);
  await expect(editor).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  await page.mouse.dblclick(
    chart.x + chart.width * 0.6 + 5,
    chart.y + chart.height * 0.6 + 8,
  );
  await expect(editor).toHaveCount(0);
});
