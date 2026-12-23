import { expect, test, type Page } from '@playwright/test';

test.use({ reducedMotion: 'reduce', colorScheme: 'dark' });

async function openDrawing(page: Page, type: string) {
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('data-route-loading', 'false');
  await expect(page.locator('.workspace-navigation [role="status"]')).toHaveText(
    'Saved to Core',
  );
  await expect(page.locator('.chart-pane [role="img"]').first()).toHaveAttribute(
    'aria-label',
    /[1-9]\d* bars/,
  );
  const tools: Record<string, [string, string]> = {
    trendline: ['Lines', 'Trend Line'],
    horizontal: ['Lines', 'Horizontal Line'],
    rectangle: ['Geometric shapes', 'Rectangle'],
    fibonacci: ['Fibonacci and Gann tools', 'Fib Retracement'],
    position: ['Prediction and measurement', 'Long Position'],
  };
  const [group, tool] = tools[type]!;
  await page
    .locator('.drawing-toolbar')
    .getByRole('button', { name: group, exact: true })
    .click();
  await page.getByRole('menuitemradio', { name: tool, exact: true }).click();
  const chart = (await page.locator('.chart-pane canvas').first().boundingBox())!;
  await page.mouse.click(chart.x + chart.width * 0.45, chart.y + chart.height * 0.35);
  if (type !== 'horizontal') {
    await page.mouse.move(chart.x + chart.width * 0.7, chart.y + chart.height * 0.6, {
      steps: 8,
    });
    await page.mouse.click(chart.x + chart.width * 0.7, chart.y + chart.height * 0.6);
  }
  await page.keyboard.press('Escape');
  await page.mouse.click(chart.x + chart.width / 4, chart.y + chart.height * 0.2, {
    button: 'right',
  });
  await page
    .getByRole('button', { name: 'Object tree', exact: true })
    .and(page.locator(':not(.chart-toolbar-object-tree)'))
    .click();
  const tree = page.getByRole('region', { name: 'Drawing objects', exact: true });
  await tree.getByRole('button', { name: /^Select drawing:/ }).click();
  await tree.getByRole('button', { name: 'Close drawing objects', exact: true }).click();
  const quick = page.getByRole('toolbar', {
    name: 'Drawing quick settings',
    exact: true,
  });
  await expect(quick).toBeVisible();
  await expect(quick).toHaveClass(/drawing-quick-settings/);
  await expect(quick.getByRole('button', { name: 'Settings', exact: true })).toHaveCSS(
    'height',
    '24px',
  );
  await quick.getByRole('button', { name: 'Settings', exact: true }).click();

  return page.locator('.drawing-settings-dialog');
}

for (const type of ['trendline', 'horizontal', 'rectangle', 'fibonacci', 'position']) {
  test(`${type} quick settings and dialog follow the compact settings surface`, async ({
    page,
  }) => {
    const dialog = await openDrawing(page, type);
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveCSS('box-shadow', 'none');
    const tabs = dialog.getByRole('tablist');
    await expect(tabs).toHaveCSS('flex-direction', 'column');
    expect((await tabs.boundingBox())!.width).toBe(144);
    await dialog.getByRole('tab', { name: 'Visibility', exact: true }).click();
    await expect(
      dialog.getByRole('checkbox', { name: 'Show drawing', exact: true }),
    ).toBeVisible();
    if (type === 'trendline') {
      await dialog.getByRole('tab', { name: 'Text', exact: true }).click();
      await expect(dialog.locator('textarea')).toHaveCSS('font-size', '11px');
      await expect(dialog.locator('textarea')).toHaveCSS('min-height', '96px');
      await dialog.getByRole('tab', { name: 'Style', exact: true }).click();
      await expect(dialog.locator('.drawing-settings__row').first()).toHaveCSS(
        'min-height',
        '34px',
      );
      await expect(dialog.getByLabel('Drawing line width')).toHaveCSS('height', '24px');
    }
    if (['rectangle', 'fibonacci', 'position'].includes(type)) {
      // Preset cards wrap their name/description instead of spilling over.
      await dialog.getByRole('tab', { name: 'Presets', exact: true }).click();
      const cards = dialog.getByRole('button', { name: /^Apply .* preset$/ });
      await expect(cards.first()).toBeVisible();
      const spills = await cards.evaluateAll(
        (nodes) =>
          nodes.filter((node) => {
            const box = node.getBoundingClientRect();

            return [...node.querySelectorAll('span')].some(
              (child) => child.getBoundingClientRect().right > box.right + 1,
            );
          }).length,
      );
      expect(spills).toBe(0);
      await dialog.screenshot({ path: `.cache/drawing-settings-${type}-presets.png` });
    }
    for (const colorScheme of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme });
      await dialog.screenshot({
        path: `.cache/drawing-settings-${type}-${colorScheme}.png`,
      });
    }
    await page.setViewportSize({ width: 390, height: 620 });
    const bounds = (await dialog.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(620);
    await expect(tabs).toHaveCSS('flex-direction', 'row');
    const done = dialog.getByRole('button', { name: 'Done', exact: true });
    const footer = (await done.boundingBox())!;
    expect(footer.y + footer.height).toBeLessThanOrEqual(bounds.y + bounds.height);
    await dialog.screenshot({ path: `.cache/drawing-settings-${type}-phone.png` });
    await done.click();
    await expect(dialog).toHaveCount(0);
  });
}
