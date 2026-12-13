import { expect, test } from '@playwright/test';
import { collectConsoleErrors } from './helpers.ts';

// Building gallery (T09), its decor section (T10), civic buildings and the waste section (P2-08):
// every view renders without console errors and within budget. P5-02: views by stage 1–8 (R, C), 1–3 (I) and farms.
// Screenshots go to test-results/shots/gallery-*.png for the style review.

const VIEWS = [
  { name: 'overview', query: 'zone=all&stage=all&state=active' },
  { name: 'stage1', query: 'zone=all&stage=1&state=active' },
  { name: 'stage4', query: 'zone=all&stage=4&state=active' },
  { name: 'stage8', query: 'zone=all&stage=8&state=active' },
  { name: 'industry-farms', query: 'zone=I&stage=all&state=active' },
  { name: 'service', query: 'zone=utility&stage=all&state=active' },
  { name: 'states', query: 'zone=C&stage=2&state=all' },
  { name: 'abandoned', query: 'zone=all&stage=5&state=abandoned' },
  { name: 'construction', query: 'zone=R&stage=all&state=construction' },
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
    await expect(page).toHaveTitle('Vibe City — Building Gallery');
    await page.waitForFunction(() => window.__gallery?.ready === true, undefined, { timeout: 60_000 });

    const info = await page.evaluate(() => window.__gallery!);
    expect(info.buildings).toBeGreaterThan(0);
    expect(info.overBudget).toBe(0);
    if (view.name === 'decor') expect(info.decor).toBeGreaterThan(100);
    // P5-02: R and C stages 1–8, I 1–3 and the farms, a band each.
    if (view.name === 'overview') expect(info.buildings).toBe(144);
    if (view.name === 'stage8') expect(info.buildings).toBe(12);
    if (view.name === 'waste') expect(info.decor).toBeGreaterThan(20);
    await expect(page.getByTestId('stats')).toContainText(`${info.buildings} buildings`);

    await page.screenshot({ path: `test-results/shots/gallery-${view.name}.png` });
    expect(errors).toEqual([]);
  });
}
