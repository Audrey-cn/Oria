import { defineConfig } from '@playwright/test';

const visualBaselineFlavor = process.env.VISUAL_BASELINE_FLAVOR?.trim();

export default defineConfig({
  testDir: './tests/screenshots',
  timeout: 30_000,
  expect: {
    timeout: 10_000,
    toHaveScreenshot: {
      animations: 'disabled',
      caret: 'hide',
      scale: 'css',
    },
  },
  // Screenshot baselines share one deterministic mock-app state. Running them
  // concurrently introduces sub-pixel/layout races across Chromium contexts.
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report/visual' }]]
    : 'list',
  // Keep visual evidence outside Playwright's default test-results directory so
  // concurrent Electron suites cannot clean it from the shared workspace.
  outputDir: 'playwright-report/visual-results',
  use: {
    // The origin is visible inside the Preview baseline, so keep it canonical.
    baseURL: 'http://localhost:4188',
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    locale: 'en-US',
    // Reviewed baselines were recorded in the project's canonical timezone.
    timezoneId: 'Asia/Shanghai',
    serviceWorkers: 'block',
    screenshot: 'only-on-failure',
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
  },
  webServer: {
    command: 'npx vite --config vite.visual.config.ts --host 127.0.0.1 --port 4188 --strictPort',
    url: 'http://127.0.0.1:4188',
    // A stale dev server can serve different assets while still satisfying the
    // health check, so visual runs always own their deterministic test server.
    reuseExistingServer: false,
    timeout: 20_000,
  },
  snapshotPathTemplate: visualBaselineFlavor
    ? `{testDir}/screenshots/__snapshots__/{testFileName}/${visualBaselineFlavor}/{arg}-{projectName}{ext}`
    : '{testDir}/screenshots/__snapshots__/{testFileName}/{arg}-{projectName}{ext}',
});
