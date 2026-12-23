import { expect, test, type Locator } from '@playwright/test';

test.use({ reducedMotion: 'reduce', colorScheme: 'dark' });

async function fitsViewport(dialog: Locator, width: number, height: number) {
  await expect
    .poll(async () => {
      const bounds = (await dialog.boundingBox())!;

      return {
        horizontal: bounds.x >= 0 && bounds.x + bounds.width <= width,
        vertical: bounds.y >= 0 && bounds.y + bounds.height <= height,
      };
    })
    .toEqual({ horizontal: true, vertical: true });
}

test('advanced indicator settings remain usable across themes and on a phone', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  // SMC Fusion and Dynamic Profile are withdrawn from the picker.
  for (const [name, file] of [['ICT HTF Candles', 'htf']]) {
    await page.getByRole('button', { name: 'Indicators', exact: true }).click();
    await page
      .getByRole('textbox', { name: 'Search indicators', exact: true })
      .fill(name!);
    await page.getByRole('button', { name: `Configure ${name}`, exact: true }).click();
    const dialog = page.getByRole('dialog', { name, exact: true });
    await expect(dialog).toBeVisible();
    expect((await dialog.boundingBox())!.width).toBeGreaterThanOrEqual(560);
    await fitsViewport(dialog, 1440, 1000);
    const search = dialog.getByRole('textbox', {
      name: `Search ${name} settings`,
      exact: true,
    });
    await search.fill('no matching setting');
    await expect(
      dialog.getByRole('status', { name: 'No matching settings', exact: true }),
    ).toBeVisible();
    await dialog.getByRole('button', { name: 'Clear search', exact: true }).click();
    if (name === 'ICT HTF Candles') {
      await dialog
        .getByRole('spinbutton', { name: 'HTF 1 candles', exact: true })
        .fill('8');
      await search.focus();
    }
    const controls = dialog.locator(
      '.overlay-settings__control input:not([type="checkbox"]), .overlay-settings__control .select__trigger',
    );
    const heights = await controls.evaluateAll((elements) =>
      elements.map((element) => element.getBoundingClientRect().height),
    );
    expect(heights.length).toBeGreaterThan(0);
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(24);
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(2);
    await dialog.screenshot({ path: `.cache/ui-review-${file}-dark.png` });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: 'light' });
    await fitsViewport(dialog, 390, 844);
    const content = dialog.locator('.overlay-settings__fields');
    expect(
      await content.evaluate((element) => element.scrollWidth <= element.clientWidth),
    ).toBe(true);
    await content.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(dialog.getByRole('button', { name: 'Done', exact: true })).toBeVisible();
    await dialog.screenshot({ path: `.cache/ui-review-${file}-phone.png` });
    {
      await page.setViewportSize({ width: 390, height: 360 });
      await fitsViewport(dialog, 390, 360);
      await expect
        .poll(() => content.evaluate((element) => element.clientHeight))
        .toBeGreaterThanOrEqual(44);
      await expect(
        dialog.getByRole('button', { name: 'Done', exact: true }),
      ).toBeVisible();
      await dialog.screenshot({ path: `.cache/ui-review-${file}-short.png` });
    }
    await dialog
      .getByRole('button', { name: `Close ${name} settings`, exact: true })
      .click();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.emulateMedia({ colorScheme: 'dark' });
  }
  await page.reload();
  await page.getByRole('button', { name: 'Indicators', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Search indicators', exact: true })
    .fill('ICT HTF Candles');
  await page
    .getByRole('button', { name: 'Configure ICT HTF Candles', exact: true })
    .click();
  await expect(
    page.getByRole('spinbutton', { name: 'HTF 1 candles', exact: true }),
  ).toHaveValue('8');
  expect(errors).toEqual([]);
});

test('indicator picker and statistics are readable at common viewport sizes', async ({
  page,
}) => {
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await page.getByRole('button', { name: 'Indicators', exact: true }).click();
  await page
    .getByRole('button', { name: 'ICT Previous Month Levels', exact: true })
    .click();
  await page
    .getByRole('button', { name: 'ICT Gap Volume Profile / POC', exact: true })
    .click();
  await page.screenshot({ path: '.cache/ui-review-indicators-dark.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  const picker = page.getByRole('dialog', { name: 'Indicators', exact: true });
  await fitsViewport(picker, 390, 844);
  for (const action of await picker
    .getByRole('button', { name: /^(Indicator settings|Remove indicator)$/ })
    .all()) {
    const box = (await action.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(30);
    expect(box.height).toBeGreaterThanOrEqual(30);
  }
  await page.screenshot({ path: '.cache/ui-review-indicators-phone.png' });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole('tab', { name: 'Statistics', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'No backtest session yet' }),
  ).toBeVisible();
  await page.screenshot({ path: '.cache/ui-review-statistics-dark.png' });
});

test('secondary labels use the actual theme palette in light and dark modes', async ({
  page,
}) => {
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  const labels = page.locator(
    '.watchlist-row__description, .report-account-metric > span',
  );
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    await expect
      .poll(async () =>
        labels.evaluateAll((elements) =>
          elements.every((element) => {
            const probe = document.createElement('span');
            probe.style.color = 'var(--muted)';
            element.appendChild(probe);
            const expected = getComputedStyle(probe).color;
            const actual = getComputedStyle(element).color;
            probe.remove();

            return actual === expected;
          }),
        ),
      )
      .toBe(true);
    expect(await labels.count()).toBeGreaterThan(3);
  }
});

test('drawing actions are reachable on a phone without hover and preserve edits', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/chart');
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
  await page
    .locator('.drawing-toolbar')
    .getByRole('button', { name: 'Lines', exact: true })
    .click();
  await page.getByRole('menuitemradio', { name: 'Horizontal Line', exact: true }).click();
  const canvas = page.locator('.chart-pane canvas').first();
  const bounds = (await canvas.boundingBox())!;
  await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.keyboard.press('Escape');
  await page.mouse.click(bounds.x + bounds.width / 3, bounds.y + bounds.height / 3, {
    button: 'right',
  });
  await page
    .getByRole('button', { name: 'Object tree', exact: true })
    .and(page.locator(':not(.chart-toolbar-object-tree)'))
    .click();
  const panel = page.getByRole('region', { name: 'Drawing objects', exact: true });
  await expect(panel).toBeVisible();
  const surface = await panel.evaluate((element) => {
    const probe = document.createElement('span');
    probe.style.background = 'var(--surface)';
    element.appendChild(probe);
    const expected = getComputedStyle(probe).backgroundColor;
    const actual = getComputedStyle(element).backgroundColor;
    probe.remove();

    return { expected, actual };
  });
  expect(surface.actual).toBe(surface.expected);
  expect(surface.actual).not.toBe('rgba(0, 0, 0, 0)');
  await page.setViewportSize({ width: 390, height: 844 });
  await fitsViewport(panel, 390, 844);
  await panel.getByRole('button', { name: 'Lock', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Unlock', exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'Hide', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Show', exact: true })).toBeVisible();
  await panel.getByRole('button', { name: /^Drawing actions:/ }).click();
  await page.getByRole('button', { name: 'Bring to front', exact: true }).click();
  await panel.screenshot({ path: '.cache/ui-review-objects-phone.png' });
  const drawings = async () =>
    (await (await page.request.get('/api/workspaces')).json())[0]?.document.layout
      .panes[0].drawings ?? [];
  await expect.poll(async () => (await drawings())[0]?.locked).toBe(true);
  await expect.poll(async () => (await drawings())[0]?.hidden).toBe(true);
  await panel.getByRole('button', { name: /^Drawing actions:/ }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect.poll(async () => (await drawings()).length).toBe(0);
  await expect(
    panel.getByRole('status', { name: 'No drawings yet', exact: true }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});
