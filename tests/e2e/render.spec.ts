import { expect, test, type Page } from '@playwright/test';
import { collectConsoleErrors, gotoGame, view, waitForCameraIdle } from './helpers.ts';

// Render foundation (T02): map on screen, picking ⇄ hover, camera controls, grid and perf overlay,
// tile events for the tools. Talks to the canvas through window.__city (dev build).

test.use({ viewport: { width: 1280, height: 800 } });

async function boot(page: Page): Promise<string[]> {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { seed: 7, speed: 0 });
  return errors;
}

const tileToScreen = (page: Page, x: number, y: number) =>
  page.evaluate(([tx, ty]) => window.__city!.tileToScreen(tx!, ty!), [x, y]);

test('64×64 map fits the screen and stays within the draw-call budget', async ({ page }) => {
  const errors = await boot(page);
  const view = await page.evaluate(() => window.__city!.view());
  expect(view.zoom).toBeCloseTo(view.maxZoom, 3);
  for (const [x, y] of [[0, 0], [63, 63], [0, 63], [63, 0]] as const) {
    const p = await tileToScreen(page, x, y);
    expect(p.x).toBeGreaterThan(0);
    expect(p.x).toBeLessThan(1280);
    expect(p.y).toBeGreaterThan(0);
    expect(p.y).toBeLessThan(800);
  }
  // 2:1 diamond: (0, 0) left, (63, 63) right, (0, 63) top, (63, 0) bottom.
  const [left, right, top, bottom] = await Promise.all([
    tileToScreen(page, 0, 0),
    tileToScreen(page, 63, 63),
    tileToScreen(page, 0, 63),
    tileToScreen(page, 63, 0),
  ]);
  expect((right.x - left.x) / (bottom.y - top.y)).toBeCloseTo(2, 2);

  await page.keyboard.press('g');
  await expect.poll(() => page.evaluate(() => window.__city!.perf().drawCalls)).toBeGreaterThan(16);
  const perf = await page.evaluate(() => window.__city!.perf());
  // 16 ground chunks + skirt + grid, plus decor since T12: 7 templates, each drawn in the main and the shadow pass.
  expect(perf.drawCalls).toBeLessThanOrEqual(40);
  expect(perf.chunksPending).toBe(0);
  await page.screenshot({ path: 'test-results/shots/render-overview.png' });
  expect(errors).toEqual([]);
});

test('hover highlights exactly the tile under the cursor, corners included', async ({ page }) => {
  const errors = await boot(page);
  for (const [x, y] of [[0, 0], [63, 63], [0, 63], [63, 0], [20, 41]] as const) {
    const p = await tileToScreen(page, x, y);
    await page.mouse.move(p.x, p.y);
    await expect.poll(() => page.evaluate(() => window.__city!.view().hover)).toEqual({ x, y });
    expect(await page.evaluate(([px, py]) => window.__city!.screenToTile(px!, py!), [p.x, p.y])).toEqual({ x, y });
  }
  // Off the map: no highlight.
  await page.mouse.move(5, 5);
  await expect.poll(() => page.evaluate(() => window.__city!.view().hover)).toBeNull();
  expect(errors).toEqual([]);
});

test('wheel zooms at the cursor, RMB/keys pan, G and F3 toggle', async ({ page }) => {
  const errors = await boot(page);
  const anchor = await tileToScreen(page, 20, 30);
  await page.mouse.move(anchor.x, anchor.y);
  const before = (await view(page)).zoom;
  await page.mouse.wheel(0, -400);
  await page.mouse.wheel(0, -400);
  await expect.poll(async () => (await view(page)).zoom).toBeLessThan(before / 2);
  await waitForCameraIdle(page); // the wheel zoom is smoothed over several frames
  // The tile under the cursor stays under the cursor (within a few pixels at the new zoom).
  const after = await tileToScreen(page, 20, 30);
  expect(Math.abs(after.x - anchor.x)).toBeLessThan(6);
  expect(Math.abs(after.y - anchor.y)).toBeLessThan(6);
  await expect.poll(async () => (await view(page)).hover).toEqual({ x: 20, y: 30 });

  // RMB drag: the map follows the pointer.
  const grabbed = await page.evaluate(([px, py]) => window.__city!.screenToTile(px!, py!), [640, 400]);
  await page.mouse.move(640, 400);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(700, 440, { steps: 4 });
  await page.mouse.move(740, 460, { steps: 4 });
  await page.mouse.up({ button: 'right' });
  expect(await page.evaluate(() => window.__city!.screenToTile(740, 460))).toEqual(grabbed);

  // Keyboard: holding D moves the view right (the map slides left). The pan speed is per second of
  // frame time, so the key stays down until the view has moved instead of for a fixed time.
  const t0 = (await view(page)).target;
  await page.keyboard.down('d');
  await expect.poll(async () => { const t = (await view(page)).target; return t.x + t.y; }).toBeGreaterThan(t0.x + t0.y + 1);
  await page.keyboard.up('d');
  const t1 = (await view(page)).target;
  expect(t1.x - t0.x).toBeCloseTo(t1.y - t0.y, 3); // screen-right is +x +y on the map
  await waitForCameraIdle(page); // no drift once the key is up

  expect(await page.evaluate(() => window.__city!.view().grid)).toBe(false);
  await page.keyboard.press('g');
  expect(await page.evaluate(() => window.__city!.view().grid)).toBe(true);
  await page.keyboard.press('g');
  expect(await page.evaluate(() => window.__city!.view().grid)).toBe(false);

  const overlay = page.getByTestId('perf-overlay');
  await expect(overlay).toBeHidden();
  await page.keyboard.press('F3');
  await expect(overlay).toBeVisible();
  await expect(overlay).toContainText('draw calls');
  await page.keyboard.press('F3');
  await expect(overlay).toBeHidden();

  await page.keyboard.press('Space');
  expect(await page.evaluate(() => window.__city!.getSnapshot().speed)).toBe(1);
  await page.keyboard.press(']');
  expect(await page.evaluate(() => window.__city!.getSnapshot().speed)).toBe(2);
  await page.keyboard.press('Space');
  expect(await page.evaluate(() => window.__city!.getSnapshot().speed)).toBe(0);
  await page.screenshot({ path: 'test-results/shots/render-zoomed.png' });
  expect(errors).toEqual([]);
});

test('tile events: LMB drag for tools, RMB click apart from RMB drag', async ({ page }) => {
  const errors = await boot(page);
  await page.evaluate(() => {
    const log: string[] = [];
    (window as unknown as { __log: string[] }).__log = log;
    const input = window.__cityDev!.input!;
    for (const type of ['tileDown', 'tileDrag', 'tileUp', 'rightClick'] as const) {
      input.on(type, (e) => log.push(`${type} ${e.x},${e.y}`));
    }
  });
  const a = await tileToScreen(page, 10, 10);
  const b = await tileToScreen(page, 12, 10);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.mouse.up();
  // A short RMB click (no movement) and an RMB drag (pan, no click).
  await page.mouse.click(a.x, a.y, { button: 'right' });
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(a.x + 40, a.y + 30, { steps: 4 });
  await page.mouse.up({ button: 'right' });
  const log = await page.evaluate(() => (window as unknown as { __log: string[] }).__log);
  expect(log[0]).toBe('tileDown 10,10');
  expect(log).toContain('tileDrag 11,10');
  expect(log).toContain('tileDrag 12,10');
  expect(log.filter((l) => l.startsWith('tileUp'))).toEqual(['tileUp 12,10']);
  expect(log.filter((l) => l.startsWith('rightClick'))).toEqual(['rightClick 10,10']);
  expect(errors).toEqual([]);
});
