import { expect, test, type Page } from '@playwright/test';
import { DEFAULT_LOADER_COLUMNS } from '../../src/shared/ui/grid-loader/config.ts';

test.use({ reducedMotion: 'reduce' });

/** Holds one route resource so the real route loader stays on screen. */
async function holdRouteLoader(page: Page) {
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/branding/zonet-logo-white.svg', async (route) => {
    await blocked;
    await route.continue();
  });

  return release;
}

test('the route loader grid renders in both themes, responds to hover, and fits mobile', async ({
  page,
}) => {
  await page.addInitScript(() => {
    // Obsolete browser density preferences must not affect the code-only density.
    localStorage.setItem('zonetrading.loader', JSON.stringify({ columns: 240 }));
  });
  const release = await holdRouteLoader(page);
  await page.goto('/chart', { waitUntil: 'domcontentloaded' });
  const loader = page.getByTestId('route-loader');
  const canvas = loader.locator('canvas');
  await expect(loader).toHaveAttribute('aria-valuenow', '80');
  await expect(loader.locator('span')).toHaveCount(0);

  const bounds = await canvas.boundingBox();
  await expect
    .poll(() =>
      canvas.evaluate((element) => {
        if (!(element instanceof HTMLCanvasElement)) {
          return 0;
        }

        return element.width / element.getBoundingClientRect().width;
      }),
    )
    .toBeGreaterThanOrEqual(1.99);
  const slope = Math.tan(Math.PI / 15);
  const logoSize = Math.min(480, bounds!.width - 32, (bounds!.height - 32) / (1 + slope));
  const columns = DEFAULT_LOADER_COLUMNS;
  const cellSize = logoSize / columns;
  const localX = Math.round(240 / cellSize) * cellSize;
  const localY = Math.round(-120 / cellSize) * cellSize;
  const point = {
    x: bounds!.width / 2 + localX,
    y: bounds!.height / 2 + localY + slope * localX,
  };
  const readCell = () =>
    canvas.evaluate((element, position) => {
      if (!(element instanceof HTMLCanvasElement)) {
        return [];
      }
      const scale = element.width / element.getBoundingClientRect().width;

      return Array.from(
        element
          .getContext('2d')!
          .getImageData(
            Math.round(position.x * scale),
            Math.round(position.y * scale),
            1,
            1,
          ).data,
      );
    }, point);

  const before = await readCell();
  await page.mouse.move(bounds!.x + point.x, bounds!.y + point.y);
  await expect.poll(readCell).not.toEqual(before);
  await page.mouse.move(0, 0);
  await expect.poll(readCell).toEqual(before);

  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(loader).toHaveAttribute('aria-valuenow', '80');
    await loader.screenshot({
      path: `test-results/skewed-grid-${theme}.png`,
      animations: 'disabled',
    });
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
  await loader.screenshot({
    path: 'test-results/skewed-grid-mobile.png',
    animations: 'disabled',
  });

  release();
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await expect(loader).toHaveCount(0);
});
