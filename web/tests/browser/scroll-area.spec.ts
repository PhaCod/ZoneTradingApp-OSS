import { expect, test, type Page } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });

async function ready(page: Page) {
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await expect(page.locator('.grid-loader:not(.grid-loader--inline)')).toHaveCount(0);
}

test('product scroll areas overlay only the thumb, support drag and keyboard, and reserve no gutter', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 640 });
  await page.goto('/chart');
  await ready(page);
  await page.getByRole('button', { name: 'Indicators', exact: true }).first().click();
  const area = page.locator('.indicator-manager__catalog-scroll');
  const viewport = area.locator('[role="region"]').first();
  const thumb = area.locator('.os-scrollbar-vertical .os-scrollbar-handle');
  const track = area.locator('.os-scrollbar-vertical .os-scrollbar-track');
  await expect(viewport).toBeVisible();
  await expect
    .poll(() =>
      viewport.evaluate((element) => element.scrollHeight > element.clientHeight + 40),
    )
    .toBe(true);
  await viewport.hover();
  await expect(thumb).toBeVisible();
  await expect(track).toHaveCSS('pointer-events', 'none');
  await expect(track).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  expect(await viewport.evaluate((element) => element.clientWidth)).toBe(
    await area.evaluate((element) => element.clientWidth),
  );

  const trackBounds = (await track.boundingBox())!;
  const rail = {
    x: trackBounds.x + trackBounds.width / 2,
    y: trackBounds.y + trackBounds.height - 8,
  };
  expect(
    await page.evaluate(
      ({ x, y }) => document.elementFromPoint(x, y)?.closest('.os-scrollbar') === null,
      rail,
    ),
  ).toBe(true);

  const handle = (await thumb.boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2 + 60, {
    steps: 8,
  });
  await page.mouse.up();
  await expect
    .poll(() => viewport.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await viewport.focus();
  await page.keyboard.press('Home');
  await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBe(0);
  await page.keyboard.press('End');
  await expect
    .poll(() => viewport.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(40);
});
