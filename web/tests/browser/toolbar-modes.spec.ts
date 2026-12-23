import { expect, test, type Page, type Locator } from '@playwright/test';

test.use({ reducedMotion: 'reduce', colorScheme: 'dark' });

const pageErrors = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => {
  const errors: string[] = [];
  pageErrors.set(page, errors);
  page.on('pageerror', (error) => errors.push(error.message));
});
test.afterEach(({ page }) => {
  expect(pageErrors.get(page)).toEqual([]);
});

async function openSettings(page: Page) {
  await page
    .getByRole('button', { name: /^(Open chart settings|Mở cài đặt chart)$/ })
    .click();
  const dialog = page.getByRole('dialog', { name: /^(Chart settings|Cài đặt chart)$/ });
  await dialog.getByRole('tab', { name: /^(Drawing tools|Công cụ vẽ)$/ }).click();

  return dialog;
}

async function setSwitch(dialog: Locator, name: string, checked: boolean) {
  const input = dialog.getByRole('switch', { name, exact: true });
  if ((await input.isChecked()) !== checked) {
    await input.locator('xpath=ancestor::label[1]').click();
  }
  await expect(input).toBeChecked({ checked });
}

async function ready(page: Page) {
  await page.goto('/chart');
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
}

for (const dock of ['left', 'right', 'top', 'bottom'] as const) {
  for (const grouped of [true, false]) {
    test(`dock ${dock}, ${grouped ? 'grouped' : 'expanded'} reserves plot space and restores compactly`, async ({
      page,
    }) => {
      page.setDefaultTimeout(8000);
      await ready(page);
      const rail = page.getByRole('toolbar', { name: 'Drawing toolbar', exact: true });
      const chart = page.locator('.chart-pane [role="img"]').first();
      const dialog = await openSettings(page);
      await setSwitch(dialog, 'Dock to chart', true);
      await setSwitch(dialog, 'Group tools into dropdowns', grouped);
      await dialog.getByRole('radio', { name: dock, exact: true }).click();
      await expect(
        dialog.getByRole('radio', { name: dock, exact: true }),
      ).toHaveAttribute('aria-checked', 'true');
      await dialog.getByRole('button', { name: 'Done', exact: true }).click();
      await expect(rail).toHaveAttribute(
        'aria-orientation',
        dock === 'left' || dock === 'right' ? 'vertical' : 'horizontal',
      );
      await expect(rail).toHaveAttribute('data-dock', dock);
      await expect
        .poll(async () => {
          const r = (await rail.boundingBox())!;
          const c = (await chart.boundingBox())!;

          return Math.abs(
            dock === 'left'
              ? c.x - r.x - r.width
              : dock === 'right'
                ? r.x - c.x - c.width
                : dock === 'top'
                  ? c.y - r.y - r.height
                  : r.y - c.y - c.height,
          );
        })
        .toBeLessThanOrEqual(1);
      const axis = (await page.getByTestId('chart-axis-controls').boundingBox())!;
      const plot = (await chart.boundingBox())!;
      expect(Math.abs(axis.y + axis.height - plot.y - plot.height)).toBeLessThanOrEqual(
        1,
      );
      expect(Math.abs(axis.x + axis.width - plot.x - plot.width)).toBeLessThanOrEqual(1);
      await rail.getByRole('button', { name: 'Hide toolbar', exact: true }).click();
      const restore = page.getByRole('button', {
        name: 'Show drawing tools',
        exact: true,
      });
      await expect(restore).toBeVisible();
      const size = (await restore.boundingBox())!;
      expect(size.width).toBeLessThanOrEqual(44);
      expect(size.height).toBeLessThanOrEqual(44);
      await expect
        .poll(async () => {
          const c = (await chart.boundingBox())!;

          return chart.evaluate((element, area) => {
            const parent = element.parentElement!.getBoundingClientRect();

            return (
              Math.abs(parent.width - area.width) + Math.abs(parent.height - area.height)
            );
          }, c);
        })
        .toBeLessThanOrEqual(2);
      await restore.click();
      await expect(rail).toBeVisible();
    });
  }
}

test('floating toolbars remain reachable after dragging, orientation changes and resize', async ({
  page,
}) => {
  await ready(page);
  const dialog = await openSettings(page);
  await setSwitch(dialog, 'Dock to chart', false);
  await dialog.getByRole('radio', { name: 'vertical', exact: true }).click();
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  const rail = page.getByRole('toolbar', { name: 'Drawing toolbar', exact: true });
  const handle = rail.getByRole('button', { name: 'Move drawing toolbar', exact: true });
  const start = (await handle.boundingBox())!;
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(1438, 998, { steps: 12 });
  await page.mouse.up();
  const inside = async () =>
    rail.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const parent = element.parentElement!.getBoundingClientRect();

      return (
        bounds.left >= parent.left &&
        bounds.top >= parent.top &&
        bounds.right <= parent.right + 1 &&
        bounds.bottom <= parent.bottom + 1
      );
    });
  await expect.poll(inside).toBe(true);
  const moved = (await rail.boundingBox())!;
  await handle.focus();
  await page.keyboard.press('ArrowLeft');
  await expect.poll(async () => (await rail.boundingBox())!.x).toBeLessThan(moved.x);
  await expect
    .poll(async () => {
      const records = await (await page.request.get('/api/workspaces')).json();
      const values = records[0]?.document?.layout?.extensions?.terminal?.values ?? {};

      return Object.keys(values).some((key) =>
        key.startsWith('zonetrading:toolbar-position:'),
      );
    })
    .toBe(true);
  const saved = (await rail.boundingBox())!;
  await page.reload();
  await expect(rail).toHaveAttribute('data-docked', 'false');
  await expect
    .poll(async () => Math.abs((await rail.boundingBox())!.x - saved.x))
    .toBeLessThanOrEqual(1);
  const settings = await openSettings(page);
  await settings.getByRole('radio', { name: 'horizontal', exact: true }).click();
  await settings.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(rail).toHaveAttribute('aria-orientation', 'horizontal');
  await expect.poll(inside).toBe(true);
  await page.setViewportSize({ width: 390, height: 600 });
  await expect.poll(inside).toBe(true);
  await expect(handle).toBeInViewport();
  await rail.getByRole('button', { name: 'Hide toolbar', exact: true }).click();
  await page.getByRole('button', { name: 'Show drawing tools', exact: true }).click();
  await expect.poll(inside).toBe(true);
});

test('toolbar settings have readable placement choices in both themes and on a phone', async ({
  page,
}) => {
  await ready(page);
  const dialog = await openSettings(page);
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(dialog.locator('.toolbar-placement__diagram')).toBeVisible();
    await page.screenshot({ path: `.cache/toolbar-settings-${colorScheme}.png` });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  for (const edge of ['left', 'right', 'top', 'bottom']) {
    await dialog.getByRole('radio', { name: edge, exact: true }).click();
    await expect(dialog.locator('.toolbar-placement__rail')).toHaveAttribute(
      'data-edge',
      edge,
    );
  }
  await page.screenshot({ path: '.cache/toolbar-settings-phone.png' });
  const bounds = (await dialog.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  expect(
    await dialog.getByRole('tabpanel').evaluate((e) => e.scrollWidth - e.clientWidth),
  ).toBeLessThanOrEqual(1);
  await setSwitch(dialog, 'Dock to chart', false);
  await dialog.getByRole('radio', { name: 'vertical', exact: true }).click();
  await page.screenshot({ path: '.cache/toolbar-settings-floating-phone.png' });
});

test('a short grouped vertical toolbar can scroll to both ends without losing tools', async ({
  page,
}) => {
  await ready(page);
  const dialog = await openSettings(page);
  await setSwitch(dialog, 'Dock to chart', true);
  await setSwitch(dialog, 'Group tools into dropdowns', true);
  await dialog.getByRole('radio', { name: 'left', exact: true }).click();
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 500 });
  const rail = page.getByRole('toolbar', { name: 'Drawing toolbar', exact: true });
  await expect(
    rail.getByRole('button', { name: 'Cursor', exact: true }),
  ).toBeInViewport();
  await rail.getByRole('button', { name: 'Hide toolbar', exact: true }).focus();
  await expect(
    rail.getByRole('button', { name: 'Hide toolbar', exact: true }),
  ).toBeInViewport();
  await rail.getByRole('button', { name: 'Cursor', exact: true }).focus();
  await expect(
    rail.getByRole('button', { name: 'Cursor', exact: true }),
  ).toBeInViewport();
});

test('toolbar placement labels follow Vietnamese while preserving their behavior', async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem('zonetrading.locale', JSON.stringify('vi')),
  );
  await ready(page);
  const dialog = await openSettings(page);
  await expect(
    dialog.getByRole('switch', { name: 'Ghim vào biểu đồ', exact: true }),
  ).toBeChecked();
  await expect(dialog.getByText('Vị trí ghim', { exact: true })).toBeVisible();
  await dialog.getByRole('radio', { name: 'right', exact: true }).click();
  await expect(dialog.getByRole('radio', { name: 'right', exact: true })).toContainText(
    'Phải',
  );
  await dialog.getByRole('button', { name: /^(Done|Xong)$/ }).click();
  await expect(
    page.getByRole('toolbar', { name: 'Drawing toolbar', exact: true }),
  ).toHaveAttribute('data-dock', 'right');
});
