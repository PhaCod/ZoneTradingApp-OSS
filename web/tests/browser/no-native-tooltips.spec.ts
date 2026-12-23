import { expect, test } from '@playwright/test';

// Hints use the shared HeroUI tooltip; the browser's native `title` tooltip is not used.
// (React Aria's visually hidden <select> carries an empty title, which shows nothing.)
test('the chart page renders no native title tooltips', async ({ page }) => {
  await page.goto('/chart');
  await expect(page.locator('.chart-pane [role="img"]').first()).toBeVisible();
  const titled = await page.evaluate(() =>
    [...document.querySelectorAll('body [title]:not([title=""])')].map(
      (element) => `${element.tagName.toLowerCase()}: ${element.getAttribute('title')}`,
    ),
  );
  expect(titled).toEqual([]);
});
