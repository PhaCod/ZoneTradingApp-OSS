import { expect, test, type Page } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });

async function openWatch(page: Page) {
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await page.getByRole('button', { name: 'Indicators', exact: true }).click();
  const search = page.getByRole('textbox', { name: 'Search indicators', exact: true });
  await search.fill('Volume Watch');
  await page
    .getByRole('button', { name: 'Volume Watch · Multi-timeframe', exact: true })
    .click();
  await search.focus();
  await search.press('Escape');

  return page.locator('section.volume-watch');
}

test('corner resize shrinks and expands the watch, preserves its anchor and saves dimensions', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const watch = await openWatch(page);
  await expect(watch.locator('tbody tr')).toHaveCount(11);
  const before = (await watch.boundingBox())!;
  const resize = watch.getByRole('button', { name: 'Resize volume watch', exact: true });
  const handle = (await resize.boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    handle.x + handle.width / 2 - 120,
    handle.y + handle.height / 2 - 160,
    { steps: 12 },
  );
  await page.mouse.up();
  await expect
    .poll(async () => (await watch.boundingBox())!.width)
    .toBeLessThan(before.width - 80);
  await expect
    .poll(async () => (await watch.boundingBox())!.height)
    .toBeLessThan(before.height - 100);
  const small = (await watch.boundingBox())!;
  expect(Math.abs(small.x - before.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(small.y - before.y)).toBeLessThanOrEqual(2);
  await expect
    .poll(async () => {
      const workspaces = await (await page.request.get('/api/workspaces')).json();

      return workspaces[0]?.document?.layout?.panes[0]?.indicators[0]?.inputs.floatingSize
        ?.width;
    })
    .toBeLessThan(before.width - 80);
  await page.reload();
  await expect
    .poll(async () => Math.abs((await watch.boundingBox())!.width - small.width))
    .toBeLessThanOrEqual(2);
  await expect
    .poll(async () => Math.abs((await watch.boundingBox())!.height - small.height))
    .toBeLessThanOrEqual(2);
  await resize.focus();
  await resize.press('ArrowRight');
  await expect
    .poll(async () => (await watch.boundingBox())!.width)
    .toBeGreaterThan(small.width + 8);
  const next = (await resize.boundingBox())!;
  await page.mouse.move(next.x + 10, next.y + 10);
  await page.mouse.down();
  await page.mouse.move(next.x + 90, next.y + 110, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(async () => (await watch.boundingBox())!.height)
    .toBeGreaterThan(small.height + 80);
  await watch.screenshot({ path: '.cache/watch-resized-desktop.png' });
  await page.setViewportSize({ width: 390, height: 500 });
  await expect
    .poll(async () => {
      const box = (await watch.boundingBox())!;

      return (
        box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 500
      );
    })
    .toBe(true);
  await watch.screenshot({ path: '.cache/watch-resized-phone.png' });
  expect(errors).toEqual([]);
});

test('cancelled corner resize restores size and does not save a draft', async ({
  page,
}) => {
  const watch = await openWatch(page);
  const before = (await watch.boundingBox())!;
  const resize = (await watch
    .getByRole('button', { name: 'Resize volume watch', exact: true })
    .boundingBox())!;
  await page.mouse.move(resize.x + 10, resize.y + 10);
  await page.mouse.down();
  await page.mouse.move(resize.x - 90, resize.y - 90, { steps: 8 });
  await expect(watch).toHaveAttribute('data-resizing', 'true');
  await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel')));
  await page.mouse.up();
  await expect
    .poll(async () => Math.abs((await watch.boundingBox())!.width - before.width))
    .toBeLessThanOrEqual(2);
  await expect
    .poll(async () => Math.abs((await watch.boundingBox())!.height - before.height))
    .toBeLessThanOrEqual(2);
  await expect(watch).not.toHaveAttribute('data-resizing');
});

for (const corner of ['nw', 'ne', 'sw', 'se'] as const) {
  test(`resize ${corner} keeps the diagonally opposite corner fixed`, async ({
    page,
  }) => {
    const watch = await openWatch(page);
    const header = (await watch.locator('header').boundingBox())!;
    await page.mouse.move(header.x + 90, header.y + 22);
    await page.mouse.down();
    await page.mouse.move(header.x + 210, header.y + 102, { steps: 8 });
    await page.mouse.up();
    await expect
      .poll(async () => (await watch.boundingBox())!.x)
      .toBeGreaterThan(header.x + 100);
    const before = (await watch.boundingBox())!;
    const handle = (await watch
      .locator(`[data-resize-corner="${corner}"]`)
      .boundingBox())!;
    const west = corner.endsWith('w');
    const north = corner.startsWith('n');
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      handle.x + handle.width / 2 + (west ? 50 : -50),
      handle.y + handle.height / 2 + (north ? 50 : -50),
      { steps: 8 },
    );
    await page.mouse.up();
    await expect
      .poll(async () => Math.round((await watch.boundingBox())!.width))
      .toBe(Math.round(before.width - 50));
    const after = (await watch.boundingBox())!;
    expect(
      Math.abs(
        (west ? after.x + after.width : after.x) -
          (west ? before.x + before.width : before.x),
      ),
    ).toBeLessThanOrEqual(2);
    expect(
      Math.abs(
        (north ? after.y + after.height : after.y) -
          (north ? before.y + before.height : before.y),
      ),
    ).toBeLessThanOrEqual(2);
  });
}

test('watch compacts text before scrolling, then permits scrolling at minimum size', async ({
  page,
}) => {
  const watch = await openWatch(page);
  await expect(watch).toHaveAttribute('data-density', 'normal');
  const font = () =>
    watch
      .locator('tbody td')
      .first()
      .evaluate((cell) => parseFloat(getComputedStyle(cell).fontSize));
  // Rows load asynchronously; wait until a real data cell has a font size.
  await expect.poll(font).toBeGreaterThan(0);
  const normal = await font();
  const resizeTo = async (width: number, height: number) => {
    const box = (await watch.boundingBox())!;
    const handle = (await watch.locator('[data-resize-corner="se"]').boundingBox())!;
    await page.mouse.move(handle.x + 9, handle.y + 9);
    await page.mouse.down();
    await page.mouse.move(
      handle.x + 9 + width - box.width,
      handle.y + 9 + height - box.height,
      { steps: 8 },
    );
    await page.mouse.up();
  };
  await resizeTo(370, 380);
  await expect(watch).toHaveAttribute('data-density', 'compact');
  expect(await font()).toBeLessThan(normal);
  await resizeTo(360, 340);
  await expect(watch).toHaveAttribute('data-density', 'dense');
  const viewport = watch.locator('[data-overlayscrollbars-viewport]');
  await expect
    .poll(() =>
      viewport.evaluate(
        (element) =>
          element.scrollWidth <= element.clientWidth + 1 &&
          element.scrollHeight <= element.clientHeight + 1,
      ),
    )
    .toBe(true);
  await watch.screenshot({ path: '.cache/watch-density-fit.png' });
  await resizeTo(240, 140);
  await expect
    .poll(() =>
      viewport.evaluate((element) => element.scrollHeight > element.clientHeight),
    )
    .toBe(true);
  expect(await font()).toBeGreaterThanOrEqual(10);
  await watch.screenshot({ path: '.cache/watch-density-minimum.png' });
});
