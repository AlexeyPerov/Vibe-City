import { expect, test } from '@playwright/test';
import { collectConsoleErrors } from './helpers.ts';

// Building gallery (T09), its decor section (T10), civic buildings and the waste section (P2-08):
// every view renders without console errors and within budget.
// Screenshots go to test-results/shots/gallery-*.png for the style review.

const VIEWS = [
  { name: 'overview', query: 'zone=all&tier=all&state=active' },
  { name: 'stage1', query: 'zone=all&tier=1&state=active' },
  { name: 'stage2', query: 'zone=all&tier=2&state=active' },
  { name: 'stage3', query: 'zone=all&tier=3&state=active' },
  { name: '2x2', query: 'zone=all&tier=large&state=active' },
  { name: 'service', query: 'zone=utility&tier=all&state=active' },
  { name: 'states', query: 'zone=C&tier=2&state=all' },
  { name: 'abandoned', query: 'zone=all&tier=2&state=abandoned' },
  { name: 'construction', query: 'zone=R&tier=all&state=construction' },
  { name: 'decor', query: 'zone=decor' },
  { name: 'civic', query: 'zone=civic&state=all' },
  { name: 'waste', query: 'zone=waste' },
];

test.use({ viewport: { width: 1600, height: 1000 } });

for (const view of VIEWS) {
  test(`gallery: ${view.name}`, async ({ page }) => {
    test.setTimeout(90_000);
    // Errors (and Svelte warnings): headless SwiftShader logs "GPU stall due to ReadPixels" warnings for screenshots.
    const errors = collectConsoleErrors(page);

    await page.goto(`/gallery.html?${view.query}`);
    await expect(page).toHaveTitle('City Builder — Building Gallery');
    await page.waitForFunction(() => window.__gallery?.ready === true, undefined, { timeout: 60_000 });

    const info = await page.evaluate(() => window.__gallery!);
    expect(info.buildings).toBeGreaterThan(0);
    expect(info.overBudget).toBe(0);
    if (view.name === 'decor') expect(info.decor).toBeGreaterThan(100);
    if (view.name === 'waste') expect(info.decor).toBeGreaterThan(20);
    await expect(page.getByTestId('stats')).toContainText(`${info.buildings} buildings`);

    await page.screenshot({ path: `test-results/shots/gallery-${view.name}.png` });
    expect(errors).toEqual([]);
  });
}
