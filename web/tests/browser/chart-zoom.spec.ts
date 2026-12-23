import path from 'node:path';
import { chromium, expect, test } from '@playwright/test';

interface ExtensionApi {
  tabs: {
    query: (filter: object) => Promise<{ id: number; url?: string }[]>;
    setZoom: (id: number, factor: number) => Promise<void>;
  };
}

test('actual browser zoom preserves price/time axes, the native chart and toolbar geometry', async ({
  baseURL,
}, testInfo) => {
  const extension = path.resolve('tests/fixtures/zoom-extension');
  const context = await chromium.launchPersistentContext(
    testInfo.outputPath('zoom-profile'),
    {
      channel: 'chromium',
      headless: true,
      viewport: { width: 1440, height: 900 },
      colorScheme: 'dark',
      reducedMotion: 'reduce',
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    },
  );
  try {
    const worker =
      context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const page = await context.newPage();
    await page.goto(`${baseURL}/chart`);
    await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
    const main = page.locator('.chart-pane [role="img"]').first();
    await main
      .locator('canvas')
      .first()
      .evaluate((canvas) => {
        canvas.dataset.instance = 'zoom';
      });
    for (const zoom of [0.9, 0.8, 0.67, 0.5, 1.25, 1]) {
      await worker.evaluate(
        async ({ url, factor }) => {
          const api = (globalThis as unknown as { chrome: ExtensionApi }).chrome;
          const tab = (await api.tabs.query({})).find((item) =>
            item.url?.startsWith(url),
          );
          if (!tab) {
            throw new Error('Chart tab not found');
          }
          await api.tabs.setZoom(tab.id, factor);
        },
        { url: baseURL!, factor: zoom },
      );
      await expect
        .poll(
          () =>
            main.evaluate((chart) => {
              const area = chart.getBoundingClientRect();
              const canvases = [...chart.querySelectorAll('canvas')];
              const price = canvases.find(
                (canvas) => canvas.clientWidth < 120 && canvas.clientHeight > 100,
              );
              const time = canvases.find(
                (canvas) => canvas.clientWidth > 200 && canvas.clientHeight < 50,
              );
              const rendered = (canvas: HTMLCanvasElement | undefined) => {
                if (!canvas) {
                  return false;
                }
                const rect = canvas.getBoundingClientRect();
                const context = canvas.getContext('2d');
                if (
                  !context ||
                  rect.right > area.right + 1 ||
                  rect.bottom > area.bottom + 1
                ) {
                  return false;
                }
                const pixels = context.getImageData(
                  0,
                  0,
                  canvas.width,
                  canvas.height,
                ).data;
                let ink = 0;
                for (let i = 0; i < pixels.length; i += 4) {
                  if (
                    pixels[i + 3]! > 100 &&
                    pixels[i]! + pixels[i + 1]! + pixels[i + 2]! > 240
                  ) {
                    ink++;
                  }
                }

                return ink > 20;
              };

              return rendered(price) && rendered(time);
            }),
          { message: `Axes must remain painted at browser zoom ${zoom}` },
        )
        .toBe(true);
      await expect(main.locator('canvas').first()).toHaveAttribute(
        'data-instance',
        'zoom',
      );
      await expect(page.locator('.workspace-tab-strip')).toHaveCSS(
        'scrollbar-width',
        'none',
      );
      await expect
        .poll(() =>
          page
            .locator('.drawing-toolbar')
            .evaluate((rail) => rail.scrollWidth - rail.clientWidth),
        )
        .toBeLessThanOrEqual(1);
    }
    await page.screenshot({ path: testInfo.outputPath('chart-after-zoom.png') });
  } finally {
    await context.close();
  }
});
