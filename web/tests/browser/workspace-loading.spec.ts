import { expect, test } from '@playwright/test';

test('the route waits for saved workspace restoration before revealing its chart', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/workspaces', async (route) => {
    await gate;
    await route.continue();
  });
  try {
    await page.goto('/chart', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.chart-pane [role="img"]')).toHaveCount(0);
    await expect(page.locator('.route-content')).toHaveAttribute('data-ready', 'false');
    await expect(page.locator('.grid-loader:not(.grid-loader--inline)')).toBeVisible();
    release();
    await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
    await expect(page.locator('.grid-loader:not(.grid-loader--inline)')).toHaveCount(0);
  } finally {
    release();
  }
});
