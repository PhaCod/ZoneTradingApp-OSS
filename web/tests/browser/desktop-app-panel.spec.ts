import { expect, test, type Page } from '@playwright/test';

type FakeHost = {
  calls: string[];
  layout: {
    managed: boolean;
    count: number;
    panel: { x: number; y: number; w: number; h: number } | null;
  };
};

/** A fake launcher behind `pywebview.api.desktop` (the host's app window only). */
async function installFakeHost(
  page: Page,
  {
    tourSeen = true,
    installerRun = '',
    wizard = false,
  }: { tourSeen?: boolean; installerRun?: string; wizard?: boolean } = {},
) {
  await page.addInitScript(
    ([seen, run, firstRun]) => {
      if (seen) {
        window.localStorage.setItem('zonetrading.panelTour.seen', '1');
      }
      // The chart UI was switched to English, the panel stays Vietnamese.
      window.localStorage.setItem('zonetrading.locale', '"en"');
      const host: FakeHost = {
        calls: [],
        layout: { managed: false, count: 0, panel: null },
      };
      (window as unknown as { fakeHost: FakeHost }).fakeHost = host;
      const strings: Record<string, string> = {
        'host.panel.title': 'ZoneTrading Server',
        'tab.server': 'Máy chủ',
        'tab.mt5': 'Tài khoản MT5',
        'tab.users': 'Người dùng',
        'tab.share': 'Chia sẻ',
        'tab.data': 'Dữ liệu',
        'tab.settings': 'Cài đặt',
        'tab.logs': 'Nhật ký',
        'status.running': 'Đang chạy',
        'status.label': 'Trạng thái',
        'host.mt5_empty': 'Chưa có tài khoản MT5 nào.',
        'button.close': 'Đóng',
        'host.tour.button': 'Hướng dẫn',
        'host.tour.next': 'Tiếp',
        'host.tour.skip': 'Bỏ qua',
        'host.tour.welcome.title': 'Chào mừng',
        'host.tour.install.title': 'Cài MT5',
        'mt5.button.install': 'Cài MT5 mới',
      };
      const results: Record<string, unknown> = {
        i18n: {
          language: 'vi',
          installerRun: run,
          languages: { vi: 'Tiếng Việt', en: 'English' },
          strings,
        },
        snapshot: {
          version: '0.4.0',
          panelRequests: 0,
          server: {
            state: 'running',
            reason: '',
            suggestedPort: null,
            url: 'http://127.0.0.1:3000',
            port: 3000,
          },
          dataDir: 'C:\\ZoneTrading',
          share: null,
          wizard: firstRun,
          pendingPasswords: [],
          arrange: true,
        },
        host_session: null,
        log_tail: { sequence: 1, lines: ['started'] },
        mt5_list: { available: true, items: [] },
      };
      const action = async () => true;
      (window as unknown as { pywebview: unknown }).pywebview = {
        api: {
          update: action,
          settings: action,
          guide: action,
          version: async () => '0.4.0',
          window_command: action,
          window_begin: action,
          window_state: async () => ({ framed: true, maximized: true }),
          desktop: async (method: string) => {
            host.calls.push(method);

            return method in results
              ? { ok: true, result: results[method] }
              : { ok: false, error: 'host.error.unknown' };
          },
          pick_path: async () => null,
          window_layout: async () => host.layout,
        },
      };
    },
    [tourSeen, installerRun, wizard] as const,
  );
}

const fakeHost = (page: Page) =>
  page.evaluate(() => (window as unknown as { fakeHost: FakeHost }).fakeHost);

test('the app panel replaces the launcher window and stays put when MT5 tiles', async ({
  page,
}) => {
  await installFakeHost(page);
  await page.goto('/chart');
  // The host account is asked for once (none here: the page stays a guest).
  await expect.poll(async () => (await fakeHost(page)).calls).toContain('host_session');

  await page.getByRole('button', { name: 'App settings' }).click();
  const panel = page.getByTestId('app-panel');
  await expect(panel).toBeVisible();
  await expect(panel.getByText('Đang chạy')).toBeVisible();
  await expect(panel.getByText('started')).toBeVisible();
  await panel.getByRole('tab', { name: 'Tài khoản MT5' }).click();
  await expect(panel.getByText('Chưa có tài khoản MT5 nào.')).toBeVisible();

  const viewport = page.viewportSize()!;
  const centred = (await panel.boundingBox())!;
  expect(Math.abs(centred.x + centred.width / 2 - viewport.width / 2)).toBeLessThan(2);

  // MT5 windows tiled beside the app no longer move or resize the panel.
  await page.evaluate(() => {
    (window as unknown as { fakeHost: FakeHost }).fakeHost.layout = {
      managed: true,
      count: 1,
      panel: { x: 0.5, y: 0, w: 0.5, h: 1 },
    };
  });
  await page.waitForTimeout(1500);
  expect(await panel.boundingBox()).toEqual(centred);

  // The user's move is kept when MT5 windows are hidden again.
  const header = panel.locator('.app-panel__header');
  const box = (await header.boundingBox())!;
  await page.mouse.move(box.x + 60, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x - 100, box.y + 40, { steps: 5 });
  await page.mouse.up();
  const moved = (await panel.boundingBox())!;
  expect(moved.x).toBeLessThan(centred.x);
  await page.evaluate(() => {
    (window as unknown as { fakeHost: FakeHost }).fakeHost.layout = {
      managed: true,
      count: 0,
      panel: null,
    };
  });
  await page.waitForTimeout(1500);
  expect(await panel.boundingBox()).toEqual(moved);

  await panel.getByRole('button', { name: 'Đóng' }).first().click();
  await expect(panel).toHaveCount(0);
});

test('the first-run guide walks the MT5 tab and can be replayed', async ({ page }) => {
  await installFakeHost(page, { tourSeen: false });
  await page.goto('/chart');
  await page.getByRole('button', { name: 'App settings' }).click();
  const panel = page.getByTestId('app-panel');
  const tour = page.getByTestId('panel-tour');
  await expect(tour.getByRole('dialog', { name: 'Chào mừng' })).toBeVisible();

  // The install step opens the MT5 tab and highlights its button.
  await tour.getByRole('button', { name: 'Tiếp' }).click();
  await expect(tour.getByRole('dialog', { name: 'Cài MT5' })).toBeVisible();
  await expect(panel.getByRole('tab', { name: 'Tài khoản MT5' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(tour.locator('.guide-tour__hole')).toBeVisible();
  const hole = (await tour.locator('.guide-tour__hole').boundingBox())!;
  const button = (await panel
    .getByRole('button', { name: 'Cài MT5 mới' })
    .boundingBox())!;
  expect(Math.abs(hole.x + 4 - button.x)).toBeLessThan(2);

  await tour.getByRole('button', { name: 'Bỏ qua' }).click();
  await expect(tour).toHaveCount(0);
  expect(
    await page.evaluate(() => window.localStorage.getItem('zonetrading.panelTour.seen')),
  ).toBe('1');

  // Replayed from the header, from the first step.
  await panel.getByRole('button', { name: 'Hướng dẫn' }).click();
  await expect(tour.getByRole('dialog', { name: 'Chào mừng' })).toBeVisible();
});

test('the app panel resizes from its edges', async ({ page }) => {
  await installFakeHost(page);
  await page.goto('/chart');
  await page.getByRole('button', { name: 'App settings' }).click();
  const panel = page.getByTestId('app-panel');
  await expect(panel).toBeVisible();
  const before = (await panel.boundingBox())!;
  const corner = (await panel.locator('[data-edge="se"]').boundingBox())!;
  await page.mouse.move(corner.x + 6, corner.y + 6);
  await page.mouse.down();
  await page.mouse.move(corner.x - 194, corner.y - 94, { steps: 5 });
  await page.mouse.up();
  const after = (await panel.boundingBox())!;
  expect(Math.round(before.width - after.width)).toBe(200);
  expect(Math.round(before.height - after.height)).toBe(100);
  expect(Math.round(after.x)).toBe(Math.round(before.x));
});

test('Share links and browsers never get the app panel', async ({ page }) => {
  await page.goto('/chart');
  await expect(page.locator('.chart-pane [role="img"]').first()).toBeVisible();
  await expect(page.getByTestId('app-panel')).toHaveCount(0);
  expect(await page.evaluate(() => 'pywebview' in window)).toBe(false);
});

test('the language picked in Setup is adopted once by the chart UI', async ({ page }) => {
  await installFakeHost(page, { installerRun: '20261212090000' });
  await page.goto('/chart');
  await expect(page.locator('html')).toHaveAttribute('lang', 'vi');
  expect(
    await page.evaluate(() => localStorage.getItem('zonetrading.installerLanguageRun')),
  ).toBe('20261212090000');
});

test('first-run setup dims the whole window around its dialog', async ({ page }) => {
  await installFakeHost(page, { wizard: true });
  await page.goto('/chart');
  const focus = page.getByTestId('setup-focus');
  await expect(focus.getByRole('dialog')).toBeVisible();
  const viewport = page.viewportSize()!;
  const box = (await focus.boundingBox())!;
  expect(box.width).toBe(viewport.width);
  expect(box.height).toBe(viewport.height);
  expect(
    await focus
      .locator('.panel-sheet')
      .evaluate((element) => getComputedStyle(element).backgroundColor),
  ).toBe('rgba(0, 0, 0, 0.62)');
});
