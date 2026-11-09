import { defineConfig, devices } from '@playwright/test';

// E2E gets its own dev server on a dedicated port, so it never reuses a server of another
// project (or of another worktree: set E2E_PORT to a free port there).
const port = Number(process.env.E2E_PORT ?? 5299);
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.spec.ts',
  outputDir: 'test-results/e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // Software WebGL in headless mode (no GPU on CI or in background runs).
        launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
      },
    },
  ],
  webServer: {
    command: `npm run dev -- --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: true,
    timeout: 60_000,
    // Dev saves of the e2e run stay out of the developer's ./saves/ (tools/vite-plugin-saves.ts).
    env: { CITY_SAVES_DIR: 'test-results/e2e-saves' },
  },
});
