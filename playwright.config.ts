import { defineConfig, devices } from '@playwright/test';
import { FIRST_STEPS_DONE, FIRST_STEPS_STORAGE_KEY } from './src/ui/first-steps-memory.ts';

// E2E gets its own servers on dedicated ports, so it never reuses a server of another project (or of
// another worktree: set E2E_PORT / E2E_PREVIEW_PORT to free ports there). D-24.
const port = Number(process.env.E2E_PORT ?? 5299);
const previewPort = Number(process.env.E2E_PREVIEW_PORT ?? 4299);
const baseURL = `http://127.0.0.1:${port}`;
const previewURL = `http://127.0.0.1:${previewPort}`;
/** The static build the `preview` project plays; kept apart from the developer's dist/. */
const buildDir = 'test-results/e2e-dist';

const chromium = {
  ...devices['Desktop Chrome'],
  // Software WebGL in headless mode (no GPU on CI or in background runs).
  launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
};

/**
 * A returning player's browser: the "First steps" checklist of a new city was closed long ago (P2-D49), so
 * it does not head the right column of every new city the tests start. The tests of the checklist (and
 * the layout tests that measure it) start from a new player's browser instead: `NEW_PLAYER` in helpers.ts.
 */
const returningPlayer = (origin: string) => ({
  cookies: [],
  origins: [{ origin, localStorage: [{ name: FIRST_STEPS_STORAGE_KEY, value: FIRST_STEPS_DONE }] }],
});

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.spec.ts',
  outputDir: 'test-results/e2e',
  // SwiftShader draws on the CPU: with every worker busy a frame can take a while. Tests wait for
  // conditions, never for fixed pauses, and these limits leave room for a loaded machine.
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      // `npm run dev`: dev saves are JSON files, the debug API is always there.
      name: 'chromium',
      testIgnore: '**/*-preview.spec.ts',
      use: { ...chromium, baseURL, storageState: returningPlayer(baseURL) },
    },
    {
      // `npm run build` + `npm run preview`: what players get (IndexedDB saves, `?debug=1` for the API).
      // The player scenarios of both prototypes and the continuity of saves run on both projects (P2-14).
      name: 'preview',
      testMatch: ['**/*-preview.spec.ts', '**/main-scenario.spec.ts', '**/city-scenario.spec.ts', '**/continuity.spec.ts'],
      metadata: { build: 'static' },
      use: { ...chromium, baseURL: previewURL, storageState: returningPlayer(previewURL) },
    },
  ],
  webServer: [
    {
      name: 'dev',
      command: `npm run dev -- --port ${port} --strictPort`,
      url: baseURL,
      reuseExistingServer: true,
      timeout: 60_000,
      // Dev saves of the e2e run stay out of the developer's ./saves/ (tools/vite-plugin-saves.ts).
      env: { CITY_SAVES_DIR: 'test-results/e2e-saves' },
    },
    {
      name: 'preview',
      // Always a fresh build of the current code: an old preview server on the port is an error, not reused.
      command: `npm run build -- --outDir ${buildDir} --emptyOutDir --logLevel error && npm run preview -- --outDir ${buildDir} --port ${previewPort} --strictPort`,
      url: previewURL,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
