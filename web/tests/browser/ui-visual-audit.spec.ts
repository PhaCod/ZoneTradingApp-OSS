import { expect, test, type Page } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });

async function ready(page: Page) {
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
}

test('color swatches render as completely filled squares in both themes', async ({
  page,
}) => {
  await page.goto('/chart');
  await ready(page);
  await page.getByRole('button', { name: 'Open chart settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Chart settings', exact: true });

  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);

    for (const tab of ['Chart', 'Canvas']) {
      await dialog.getByRole('tab', { name: tab, exact: true }).click();
      const pickers = dialog.locator('.zt-control-color');
      await expect(pickers.first()).toBeVisible();
      const results = await pickers.evaluateAll((elements) =>
        elements.map((root) => {
          const trigger = root.querySelector('button')!;
          const swatch = root.querySelector('.color-swatch')!;
          const rootStyle = getComputedStyle(root);
          const triggerStyle = getComputedStyle(trigger);
          const swatchStyle = getComputedStyle(swatch);
          const t = trigger.getBoundingClientRect();
          const s = swatch.getBoundingClientRect();

          return {
            square: Math.abs(s.width - s.height) <= 0.5 && s.width >= 14,
            fills:
              Math.abs(s.width - t.width) <= 0.5 && Math.abs(s.height - t.height) <= 0.5,
            noPadding:
              rootStyle.paddingTop === '0px' &&
              rootStyle.paddingLeft === '0px' &&
              triggerStyle.paddingTop === '0px',
            noFrameBackground:
              /rgba\(0, 0, 0, 0\)|transparent/.test(rootStyle.backgroundColor) &&
              /rgba\(0, 0, 0, 0\)|transparent/.test(triggerStyle.backgroundColor),
            noInnerBorder:
              swatchStyle.borderTopWidth === '0px' &&
              rootStyle.borderTopWidth === '0px' &&
              !swatchStyle.boxShadow.includes('inset'),
            colorLayerCoversBox:
              swatchStyle.backgroundImage.startsWith('linear-gradient') &&
              /^(auto|auto auto)(,|$)/.test(swatchStyle.backgroundSize),
          };
        }),
      );

      expect(results.length).toBeGreaterThan(0);
      for (const result of results) {
        expect(result).toEqual({
          square: true,
          fills: true,
          noPadding: true,
          noFrameBackground: true,
          noInnerBorder: true,
          colorLayerCoversBox: true,
        });
      }
    }

    await dialog.screenshot({ path: `.cache/ui-audit-swatches-${colorScheme}.png` });
  }
});

for (const [width, height] of [
  [390, 844],
  [360, 740],
] as const) {
  test(`navbar workspace tabs scroll without overflowing at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/chart');
    await ready(page);
    for (let index = 0; index < 3; index += 1) {
      await page.getByRole('button', { name: 'New workspace', exact: true }).click();
      await ready(page);
    }
    await expect(page.locator('.workspace-tab-shell')).toHaveCount(4);

    for (const colorScheme of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
      await expect
        .poll(() =>
          page.evaluate(() => {
            const navbar = document.querySelector('.chart-navbar')!;
            const strip = document.querySelector('.workspace-tab-strip')!;
            const active = document.querySelector(
              '.workspace-tab-shell[data-active="true"]',
            )!;
            const tops = [...document.querySelectorAll('.workspace-tab-shell')].map(
              (shell) => Math.round(shell.getBoundingClientRect().top),
            );
            const s = strip.getBoundingClientRect();
            const a = active.getBoundingClientRect();

            return {
              page: document.documentElement.scrollWidth <= window.innerWidth,
              navbar: navbar.scrollWidth <= navbar.clientWidth,
              singleRow: new Set(tops).size === 1,
              stripScrolls:
                getComputedStyle(strip).overflowX === 'auto' &&
                strip.scrollWidth > strip.clientWidth,
              activeVisible: a.left >= s.left - 0.5 && a.right <= s.right + 0.5,
            };
          }),
        )
        .toEqual({
          page: true,
          navbar: true,
          singleRow: true,
          stripScrolls: true,
          activeVisible: true,
        });

      for (const control of [
        page.getByRole('button', { name: 'Workspace menu', exact: true }),
        page.getByRole('button', { name: 'New workspace', exact: true }),
        page.getByRole('button', { name: 'Open chart settings', exact: true }),
        page.getByRole('button', { name: 'Sign in', exact: true }),
      ]) {
        await expect(control).toBeVisible();
        const box = (await control.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
      }

      await page.screenshot({
        path: `.cache/ui-audit-navbar-${width}-${colorScheme}.png`,
        clip: { x: 0, y: 0, width, height: 120 },
      });
    }
  });
}

test('workspace sync recovery button matches the compact navbar controls', async ({
  page,
}) => {
  await page.goto('/chart');
  await ready(page);
  await page.route('**/api/workspaces**', (route) => route.abort());
  await page.getByRole('button', { name: 'New workspace', exact: true }).click();
  const trigger = page.getByRole('button', { name: 'Workspace menu', exact: true });
  await trigger.click();
  const sync = page.locator('.workspace-menu .workspace-menu-sync');
  await expect(sync).toBeVisible({ timeout: 15000 });

  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(sync).toHaveCSS('height', '26px');
    await expect(sync).toHaveCSS('border-radius', '6px');
    await expect(sync).toHaveCSS('font-size', '11px');
    await expect(trigger).toHaveCSS('border-radius', '6px');
    await expect(sync.locator('svg')).toHaveCSS('width', '13px');
    await expect(sync.locator('svg')).toHaveCSS('height', '13px');
    const triggerBox = (await trigger.boundingBox())!;
    const syncBox = (await sync.boundingBox())!;
    expect(Math.abs(triggerBox.height - syncBox.height)).toBeLessThanOrEqual(1);
    await page
      .locator('.workspace-menu')
      .screenshot({ path: `.cache/ui-audit-sync-${colorScheme}.png` });
  }
});
