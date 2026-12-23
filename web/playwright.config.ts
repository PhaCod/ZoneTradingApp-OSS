import path from 'node:path';
import { defineConfig } from '@playwright/test';

process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(
  import.meta.dirname,
  '.cache/ms-playwright',
);

export default defineConfig({
  testDir: './tests/browser',
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:5174',
    browserName: 'chromium',
    headless: true,
    viewport: { width: 1440, height: 1000 },
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      command:
        'python -m uvicorn tests.browser_app:app --app-dir ../core --host 127.0.0.1 --port 3001',
      url: 'http://127.0.0.1:3001/health',
      reuseExistingServer: false,
      timeout: 30000,
    },
    {
      command:
        process.env.PLAYWRIGHT_USE_PREVIEW === '1'
          ? 'npm run preview -- --host 127.0.0.1 --port 5174'
          : 'npm run dev -- --port 5174',
      url: 'http://127.0.0.1:5174/chart',
      reuseExistingServer: false,
      timeout: 30000,
      env: { ZONETRADING_API_TARGET: 'http://127.0.0.1:3001' },
    },
  ],
});
