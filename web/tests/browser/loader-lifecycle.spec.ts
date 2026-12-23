import { expect, test } from '@playwright/test';

test('boot paints one loader and theme changes preserve its fill until real work completes', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' });
  let releaseEntry!: () => void;
  let releaseLogo!: () => void;
  const entryGate = new Promise<void>((resolve) => {
    releaseEntry = resolve;
  });
  const logoGate = new Promise<void>((resolve) => {
    releaseLogo = resolve;
  });
  await page.route(
    /\/(?:assets\/index-[^/]+\.js|src\/main\.tsx)(?:\?.*)?$/,
    async (route) => {
      await entryGate;
      await route.continue();
    },
  );
  await page.route('**/branding/zonet-logo-white.svg', async (route) => {
    await logoGate;
    await route.continue();
  });
  await page.addInitScript(() => {
    const width = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width')!;
    Object.defineProperty(HTMLCanvasElement.prototype, 'width', {
      ...width,
      set(this: HTMLCanvasElement, value: number) {
        if (this.closest('.grid-loader')) {
          this.dataset.sizeWrites = String(Number(this.dataset.sizeWrites ?? 0) + 1);
        }
        width.set!.call(this, value);
      },
    });
    const seen = new Set<Element>();
    new MutationObserver(() => {
      document
        .querySelectorAll('.grid-loader:not(.grid-loader--inline)')
        .forEach((loader) => {
          seen.add(loader);
        });
      document.documentElement.dataset.loaderMounts = String(seen.size);
    }).observe(document, { childList: true, subtree: true });
  });

  try {
    await page.goto('/chart', { waitUntil: 'commit' });
    await expect(page.locator('#root')).toBeEmpty();
    await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(8, 8, 8)');
    await expect(page.locator('.preboot-logo, .preboot-grid')).toHaveCount(0);
    releaseEntry();

    const loader = page.locator('.grid-loader:not(.grid-loader--inline)');
    await expect(loader).toHaveCount(1);
    await expect(loader).toHaveAttribute('aria-valuenow', '80');
    const canvas = loader.locator('canvas');
    await expect(
      canvas,
      'initial ResizeObserver must not clear the canvas twice',
    ).toHaveAttribute('data-size-writes', '1');
    const countBlue = () =>
      canvas.evaluate((element) => {
        const surface = element as HTMLCanvasElement;
        const data = surface
          .getContext('2d')!
          .getImageData(0, 0, surface.width, surface.height).data;
        let count = 0;
        for (let index = 0; index < data.length; index += 4) {
          if (data[index] === 0 && data[index + 2]! > 180 && data[index + 3] === 255) {
            count++;
          }
        }

        return count;
      });
    await expect.poll(countBlue).toBeGreaterThan(20000);
    // Wait for interpolation to settle at the held task boundary, not a simulated percent.
    await expect
      .poll(async () => {
        const before = await countBlue();
        await page.evaluate(
          () =>
            new Promise<void>((resolve) => {
              requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
            }),
        );

        return Math.abs((await countBlue()) - before);
      })
      .toBe(0);

    await page.screenshot({ path: 'test-results/loader-radial-dark.png' });
    const falloff = await canvas.evaluate((element) => {
      const surface = element as HTMLCanvasElement;
      const scale = surface.width / surface.getBoundingClientRect().width;
      const context = surface.getContext('2d')!;
      const pixelAt = (x: number, y: number) =>
        Array.from(
          context.getImageData(
            Math.round(surface.width / 2 + x * scale),
            Math.round(surface.height / 2 + y * scale),
            1,
            1,
          ).data,
        );

      return {
        ring: [
          [300, 0],
          [-300, 0],
          [0, 300],
          [0, -300],
        ].map(([x, y]) => pixelAt(x!, y!)),
        outer: pixelAt(450, 0),
        edge: pixelAt(700, 0),
      };
    });
    const alphas = falloff.ring.map((pixel) => pixel[3]!);
    expect(
      Math.max(...alphas) - Math.min(...alphas),
      'falloff must be circular in screen coordinates',
    ).toBeLessThanOrEqual(1);
    expect(Math.min(...alphas)).toBeGreaterThan(falloff.outer[3]!);
    expect(falloff.outer[3]).toBeGreaterThan(0);
    expect(falloff.edge[3]).toBe(0);
    for (const pixel of falloff.ring) {
      expect(
        Math.max(...pixel.slice(0, 3)),
        'grid must not introduce white hairlines',
      ).toBeLessThan(65);
    }

    const baseline = await countBlue();
    const [samples] = await Promise.all([
      canvas.evaluate(async (element) => {
        const surface = element as HTMLCanvasElement;
        const counts: number[] = [];
        for (let frame = 0; frame < 12; frame++) {
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          const data = surface
            .getContext('2d')!
            .getImageData(0, 0, surface.width, surface.height).data;
          let count = 0;
          for (let index = 0; index < data.length; index += 4) {
            if (data[index] === 0 && data[index + 2]! > 180 && data[index + 3] === 255) {
              count++;
            }
          }
          counts.push(count);
        }

        return counts;
      }),
      page.emulateMedia({ colorScheme: 'light' }),
    ]);
    expect(Math.min(...samples), 'theme must not restart the logo fill').toBeGreaterThan(
      baseline * 0.95,
    );
    await expect(loader).toHaveAttribute('data-theme', 'light');
    await expect(
      canvas,
      'theme changes must repaint without clearing geometry',
    ).toHaveAttribute('data-size-writes', '1');
    await expect(loader).toHaveAttribute('data-exiting', 'false');
    await expect(page.locator('.route-content')).toHaveAttribute('data-ready', 'false');

    releaseLogo();
    await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
    await expect(loader).toHaveCount(0);
    await expect(page.locator('html')).toHaveAttribute('data-loader-mounts', '1');
    await expect(page.getByRole('img', { name: /[1-9]\d* bars/ })).toBeVisible();
  } finally {
    releaseEntry();
    releaseLogo();
  }
});
