import { expect, test, type Page } from '@playwright/test';

// Roads, highway and zones on the ground (T11): a 4×4 grid of blocks off the highway, zoned R/C/I;
// incremental chunk rebuilds; draw calls; screenshots of every road piece for review.
// Seed 42 on 64×64: the highway runs along X on row 39.

test.use({ viewport: { width: 1280, height: 800 } });

async function boot(page: Page, errors: string[]): Promise<void> {
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console: ${msg.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  await page.goto('/?seed=42&speed=0');
  await expect(page).toHaveTitle('City Builder');
  await page.waitForFunction(() => (window.__city?.perf().drawCalls ?? 0) > 0, undefined, { timeout: 30_000 });
}

/** Streets every 5 tiles (x, y = 20…35) down to the highway, a crossing over it, a dead end, a lone tile, zoned blocks. */
async function buildBlocks(page: Page): Promise<void> {
  const ok = await page.evaluate(() => {
    const city = window.__city!;
    const line = (x0: number, y0: number, x1: number, y1: number): boolean => {
      const path = [];
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) path.push({ x, y });
      return city.dispatch({ type: 'buildRoad', path }).ok;
    };
    const results: boolean[] = [];
    for (const x of [20, 25, 30, 35]) results.push(line(x, 20, x, 38));
    for (const y of [20, 25, 30, 35]) results.push(line(20, y, 35, y));
    results.push(line(30, 40, 30, 44), line(36, 27, 38, 27), line(45, 30, 45, 30));
    const zones = [['R', 21, 21], ['C', 26, 21], ['I', 31, 21], ['R', 21, 26], ['R', 26, 26], ['C', 31, 26], ['I', 21, 31], ['C', 26, 31], ['R', 31, 31]] as const;
    for (const [zone, x, y] of zones) results.push(city.dispatch({ type: 'zone', rect: { x, y, w: 4, h: 4 }, zone }).ok);
    return results.every(Boolean);
  });
  expect(ok).toBe(true);
}

/** Waits until the chunk queue is empty and returns how many chunk meshes were rebuilt so far. */
async function settledRebuilds(page: Page): Promise<number> {
  await expect.poll(() => page.evaluate(() => window.__cityDev!.renderer!.chunks.stats.pending)).toBe(0);
  return page.evaluate(() => window.__cityDev!.renderer!.chunks.stats.rebuiltTotal);
}

async function shot(page: Page, name: string, x: number, y: number, zoom: number): Promise<void> {
  await page.evaluate(
    ([fx, fy, z]) => {
      const camera = window.__cityDev!.renderer!.camera;
      camera.setZoom(z!);
      camera.focus(fx!, fy!);
    },
    [x, y, zoom],
  );
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await page.screenshot({ path: `test-results/shots/ground-${name}.png` });
}

test('road edits rebuild only the chunks they touch; the city stays within the draw-call budget', async ({ page }) => {
  const errors: string[] = [];
  await boot(page, errors);
  await buildBlocks(page);
  const base = await settledRebuilds(page);

  const build = (path: { x: number; y: number }[]) => page.evaluate((p) => window.__city!.dispatch({ type: 'buildRoad', path: p }).ok, path);
  // Inside one chunk: one ground mesh.
  expect(await build([{ x: 8, y: 8 }, { x: 9, y: 8 }])).toBe(true);
  const afterInner = await settledRebuilds(page);
  expect(afterInner - base).toBe(1);
  // A street from x = 16 to the grid at x = 20, all in one chunk.
  expect(await build([16, 17, 18, 19].map((x) => ({ x, y: 30 })))).toBe(true);
  const afterStreet = await settledRebuilds(page);
  expect(afterStreet - afterInner).toBe(1);
  // One tile across the chunk border: the neighbour's mask changes, so its chunk rebuilds too.
  expect(await build([{ x: 15, y: 30 }])).toBe(true);
  const afterBorder = await settledRebuilds(page);
  expect(afterBorder - afterStreet).toBe(2);
  // Demolishing it again: the same two chunks.
  expect(await page.evaluate(() => window.__city!.dispatch({ type: 'bulldoze', rect: { x: 15, y: 30, w: 1, h: 1 } }).ok)).toBe(true);
  expect((await settledRebuilds(page)) - afterBorder).toBe(2);

  await page.keyboard.press('g');
  await expect.poll(() => page.evaluate(() => window.__city!.perf().drawCalls)).toBeGreaterThan(17);
  expect(await page.evaluate(() => window.__city!.perf().drawCalls)).toBeLessThanOrEqual(40);
  expect(errors).toEqual([]);
});

test('screenshots: blocks, highway junctions, every road piece', async ({ page }) => {
  const errors: string[] = [];
  await boot(page, errors);
  await buildBlocks(page);
  await settledRebuilds(page);
  // Pieces the masks produce: crossings, tees, a corner, a dead end, a lone tile, highway tee and cross.
  const pieces = await page.evaluate(() => {
    const at = (x: number, y: number) => window.__city!.getTile(x, y)!.roadMask;
    return { cross: at(25, 25), tee: at(25, 20), corner: at(20, 20), end: at(38, 27), single: at(45, 30), highwayCross: at(30, 39) };
  });
  expect(pieces).toEqual({ cross: 15, tee: 14, corner: 6, end: 8, single: 0, highwayCross: 15 });

  await shot(page, 'overview', 32, 32, 80);
  await shot(page, 'blocks', 28, 30, 14);
  await shot(page, 'corner-tee', 21.5, 21.5, 7);
  await shot(page, 'highway-cross', 30, 38, 6);
  await shot(page, 'highway-tee', 24, 38, 6);
  await shot(page, 'dead-end', 37, 28, 6);
  await shot(page, 'single', 45, 30, 6);
  expect(errors).toEqual([]);
});
