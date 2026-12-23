import { expect, test } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });

test('dragging the splitter resizes the bottom panel and keeps the height', async ({
  page,
}) => {
  await page.goto('/chart');
  const splitter = page.getByRole('separator', { name: 'Resize bottom panel' });
  await expect(splitter).toBeVisible();
  const handle = (await splitter.boundingBox())!;
  const panel = page.locator('.terminal-bottom-panel').first();
  const before = (await panel.boundingBox())!.height;

  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2, handle.y - 80, { steps: 4 });
  await page.mouse.up();
  await expect
    .poll(async () => (await panel.boundingBox())!.height)
    .toBeGreaterThan(before + 60);
  const resized = (await panel.boundingBox())!.height;

  await page.reload();
  await expect(splitter).toBeVisible();
  await expect
    .poll(async () => Math.round((await panel.boundingBox())!.height))
    .toBe(Math.round(resized));
});
