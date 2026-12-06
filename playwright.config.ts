import { defineConfig } from '@playwright/test';

/**
 * Browser E2E for the demo flow (e2e/*.spec.ts).
 *   npm run e2e                 # starts the API (demo mode) and the web app if they are not running
 *   npm run e2e:screenshots     # same, and refreshes docs/screenshots/*.png
 * The API keeps state in memory, so each run creates its own event.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 180_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:3000',
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
    locale: 'zh-TW',
    timezoneId: 'Asia/Taipei',
    trace: 'off',
  },
  webServer: [
    {
      command: 'npx tsx apps/api/src/server.ts',
      url: 'http://localhost:4000/api/health',
      // Three browser sessions share one IP; a higher limit lets the suite run back to back.
      env: { ME_ID_MODE: 'demo', PORT: '4000', WEB_ORIGIN: 'http://localhost:3000', RATE_LIMIT_MAX: '5000' },
      reuseExistingServer: true,
      timeout: 120_000,
    },
    {
      command: 'npm --workspace @fairdrop/web run dev',
      url: 'http://localhost:3000',
      reuseExistingServer: true,
      timeout: 180_000,
    },
  ],
});
