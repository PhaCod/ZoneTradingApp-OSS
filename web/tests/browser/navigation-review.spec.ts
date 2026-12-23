import { expect, test, type Page } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });

async function openChart(page: Page) {
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await expect(page.locator('.grid-loader:not(.grid-loader--inline)')).toHaveCount(0);
}

test('workspace rename works through the menu and double-click, persists, and restores focus', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await openChart(page);
  await page.getByRole('button', { name: 'Workspace menu', exact: true }).click();
  await page.getByRole('button', { name: 'Rename', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Rename workspace', exact: true });
  const input = dialog.getByRole('textbox', { name: 'Workspace name', exact: true });
  await expect(input).toBeFocused();
  await input.fill('Market research');
  await dialog.getByRole('button', { name: 'Save name', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.workspace-tab')).toHaveText('Market research');
  await expect(page.locator('.workspace-tab')).toBeFocused();
  await expect(page.locator('.workspace-navigation [role="status"]')).toHaveText(
    'Saved to Core',
  );
  const records = await (await page.request.get('/api/workspaces')).json();
  expect(records[0].document.name).toBe('Market research');
  expect(records[0].document.layout.name).toBe('Market research');
  await page.reload();
  await expect(page.locator('.workspace-tab')).toHaveText('Market research');
  await expect(page.locator('.grid-loader:not(.grid-loader--inline)')).toHaveCount(0);
  await page.locator('.workspace-tab').dblclick();
  const inlineName = page.getByRole('textbox', { name: 'Workspace name', exact: true });
  await expect(inlineName).toBeFocused();
  await inlineName.fill('Updated research');
  await inlineName.press('Enter');
  await expect(page.locator('.workspace-tab')).toHaveText('Updated research');
});

test('guest settings and login stay consistent and fit light/dark mobile layouts', async ({
  page,
}, testInfo) => {
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize({ width: 390, height: 700 });
    await openChart(page);
    await page
      .locator('.chart-navbar')
      .getByRole('button', { name: 'Settings', exact: true })
      .click();
    const settings = page.locator('.profile-menu');
    await expect(settings).toBeVisible();
    await expect(
      settings.getByRole('button', { name: 'Chart appearance', exact: true }),
    ).toHaveCount(0);
    expect(
      await settings.evaluate((menu) => {
        const button = menu.querySelector('.profile-setting-action')!;
        const label = menu.querySelector('.profile-setting-row > span')!;
        const own = getComputedStyle(button);
        const reference = getComputedStyle(label);
        const icon = button.querySelector('svg')!;

        return {
          iconInside: button.contains(icon),
          width: button.clientWidth > menu.clientWidth * 0.8,
          font:
            own.fontSize === reference.fontSize &&
            own.fontWeight === reference.fontWeight &&
            own.color === reference.color,
        };
      }),
    ).toEqual({ iconInside: true, width: true, font: true });
    await page.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await page
      .locator('.chart-navbar')
      .getByRole('button', { name: 'Sign in', exact: true })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Sign in', exact: true });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole('textbox', { name: 'Email', exact: true }),
    ).toBeFocused();
    await expect(
      dialog.getByText(/Guest workspaces|Sign in with your existing/),
    ).toHaveCount(0);
    await expect(
      dialog.getByRole('img', { name: 'ZoneT logo', exact: true }),
    ).toBeVisible();
    await expect(page.locator('[data-slot="modal-backdrop"]')).toHaveCSS('opacity', '1');
    const bounds = (await dialog.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
    await page.screenshot({ path: testInfo.outputPath(`login-${theme}.png`) });
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  }
});

test('short chart layouts scroll the drawing tools without a horizontal bar or shrinking buttons', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 360 });
  await openChart(page);
  const rail = page.locator('.drawing-toolbar');
  await expect(rail).toHaveAttribute(
    'data-overlayscrollbars-viewport',
    /scrollbarHidden/,
  );
  expect(
    await rail.evaluate((element) => element.scrollWidth - element.clientWidth),
  ).toBeLessThanOrEqual(1);
  const cursor = rail.getByRole('button', { name: 'Cursor', exact: true });
  const initialHeight = (await cursor.boundingBox())!.height;
  expect(initialHeight).toBeGreaterThanOrEqual(28);
  await rail.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
    element.scrollTop = element.scrollHeight;
  });
  await expect(
    rail.getByRole('button', { name: 'Hide toolbar', exact: true }),
  ).toBeInViewport();
  expect((await cursor.boundingBox())!.height).toBe(initialHeight);
  await expect(
    page.locator('.drawing-toolbar .os-scrollbar-horizontal'),
  ).not.toBeVisible();
});
