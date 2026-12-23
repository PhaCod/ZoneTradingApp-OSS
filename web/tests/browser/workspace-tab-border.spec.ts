import { expect, test } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });

test('workspace tab outline wraps both lower feet and stays inside the scroll strip', async ({
  page,
}) => {
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    const active = page.locator('.workspace-tab-shell[data-active="true"]');
    const svg = active.locator('.workspace-tab-outline');
    await expect(svg).toHaveCount(1);
    const path = svg.locator('path');
    expect((await path.getAttribute('d'))?.match(/A8 8/g)).toHaveLength(2);
    expect(await path.evaluate((element) => getComputedStyle(element).strokeWidth)).toBe(
      '1px',
    );
    expect(await path.evaluate((element) => getComputedStyle(element).stroke)).not.toBe(
      'none',
    );
    const strip = (await page.locator('.workspace-tab-strip').boundingBox())!;
    const outline = (await svg.boundingBox())!;
    expect(outline.x).toBeGreaterThanOrEqual(strip.x);
    expect(outline.x + outline.width).toBeLessThanOrEqual(strip.x + strip.width + 1);
    await page
      .locator('.chart-navbar')
      .screenshot({ path: `.cache/tab-border-${colorScheme}.png` });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const active = page.locator('.workspace-tab-shell[data-active="true"]');
  await expect(active.locator('.workspace-tab-outline')).toBeVisible();
  await page.locator('.chart-navbar').screenshot({ path: '.cache/tab-border-phone.png' });
});
