// Runs before `playwright test` (npm run test:e2e): fail fast with a clear hint
// instead of a per-test "Executable doesn't exist" error.
import { existsSync } from 'node:fs';
import { chromium } from '@playwright/test';

const executable = chromium.executablePath();
if (!existsSync(executable)) {
  console.error(
    [
      'Playwright Chromium is not installed for this @playwright/test version.',
      `Expected: ${executable}`,
      'Install it once with:  npx playwright install chromium',
    ].join('\n'),
  );
  process.exit(1);
}
