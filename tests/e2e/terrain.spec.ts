import { expect, test, type Page } from '@playwright/test';
import {
  aimAt,
  collectConsoleErrors,
  funds,
  gotoGame,
  hoverTile,
  preview,
  settleChunks,
  snapshot,
  startDrag,
  tileInfo,
  waitForCameraIdle,
} from './helpers.ts';

// Terrain and water (P5-01, GAME_DESIGN proto-5 §1): a River city made in the New city dialog, a bridge built with the
// mouse, a zone on a slope, the "on water" reason under the cursor, and picking that lands on the tile under the
// cursor on hills. The River map of seed 2026 at 32×32 (fixtures/saves/README.md, `e2e-terrain`): the highway runs
// north–south at x = 20 and crosses the river on rows 19–23; the north bank climbs to ~45 m in the west.

test.use({ viewport: { width: 1280, height: 800 } });

const RIVER_ROWS = [19, 20, 21, 22, 23];

async function newRiverCity(page: Page): Promise<void> {
  await page.getByTestId('open-new-city').click();
  const dialog = page.getByTestId('new-city-dialog');
  await expect(dialog).toBeVisible();
  await page.getByTestId('new-city-name').fill('Bridgeport');
  await page.getByTestId('new-city-seed').fill('2026');
  await dialog.locator('label', { has: page.getByTestId('new-city-size-32') }).click();
  await dialog.locator('label', { has: page.getByTestId('new-city-preset-river') }).click();
  await expect(page.getByTestId('new-city-preset-river')).toBeChecked();
  // The preview is the map the city gets: a 32-pixel canvas with water in it.
  const preview = page.getByTestId('new-city-preview');
  await expect(preview).toBeVisible();
  await expect.poll(() => preview.evaluate((c: HTMLCanvasElement) => c.width)).toBe(32);
  const blue = await preview.evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext('2d')!.getImageData(8, 21, 1, 1).data;
    return (d[2] ?? 0) - (d[1] ?? 0);
  });
  expect(blue).toBeGreaterThan(0);
  await page.getByTestId('new-city-create').click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => (await snapshot(page)).name).toBe('Bridgeport');
  // The River map: water under the highway's bridge, the bank above the water level.
  expect((await tileInfo(page, { x: 20, y: 21 })).road).toBe(2);
  expect((await tileInfo(page, { x: 20, y: 21 })).elevation).toBeLessThan(20);
  expect((await tileInfo(page, { x: 8, y: 17 })).elevation).toBeGreaterThanOrEqual(20);
  await page.keyboard.press('Escape');
}

test('a River city from the New city dialog: a bridge by mouse, a zone on a slope, "on water" under the cursor', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { seed: 7, speed: 0, autosave: 0 });
  await newRiverCity(page);
  await aimAt(page, { x: 10, y: 19 }, 22);
  await waitForCameraIdle(page);
  await settleChunks(page);

  // A road from the north bank across the river: 3 land tiles at $10 and a 5-tile bridge at ×5.
  await page.keyboard.press('r');
  await startDrag(page, { x: 8, y: 17 }, { x: 8, y: 24 });
  await expect.poll(async () => (await preview(page))?.okTiles.length).toBe(8);
  const p = (await preview(page))!;
  expect(p.badTiles).toEqual([]);
  expect(p.result.cost).toBe(3 * 10 + 5 * 50);
  const tooltip = page.getByTestId('tool-tooltip');
  await expect(tooltip).toContainText('Bridge 5 tiles: $250');
  const before = await funds(page);
  await page.mouse.up();
  expect(before - (await funds(page))).toBe(280);
  for (const y of RIVER_ROWS) expect((await tileInfo(page, { x: 8, y })).road).toBe(1);

  // A road that ends in the water builds no bridge: its water tiles are red with the reason.
  await startDrag(page, { x: 12, y: 18 }, { x: 12, y: 21 });
  await expect.poll(async () => (await preview(page))?.badTiles.length).toBe(3);
  expect((await preview(page))!.issue).toBe('bridge_shape');
  await expect(tooltip).toContainText('A bridge runs straight across the water');
  await page.keyboard.press('Escape');
  await page.mouse.up();

  // The zone tool over the river: the reason under the cursor.
  await page.keyboard.press('1');
  await hoverTile(page, { x: 14, y: 21 });
  await expect.poll(async () => (await preview(page))?.issue).toBe('on_water');
  await expect(page.getByTestId('tool-reason')).toHaveText('On water: this needs land');

  // A zone on the north bank's slope costs more than on flat land, and the charge is the preview.
  await startDrag(page, { x: 2, y: 13 }, { x: 6, y: 16 });
  // No road reaches these lots yet: they are amber (warnings), not red, and all 20 are zoned.
  await expect.poll(async () => (await preview(page))?.result.affected.length).toBe(20);
  const zone = (await preview(page))!;
  expect(zone.badTiles).toEqual([]);
  expect(zone.result.cost).toBeGreaterThan(20 * 10);
  const beforeZone = await funds(page);
  await page.mouse.up();
  expect(beforeZone - (await funds(page))).toBe(zone.result.cost);
  expect((await tileInfo(page, { x: 4, y: 14 })).zone).toBe(1);
  await page.screenshot({ path: 'test-results/shots/terrain-river.png' });
  expect(errors).toEqual([]);
});

test('picking on hills: the cursor over a hill tile points at that tile', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { seed: 3, size: 64, preset: 'hills', speed: 0, autosave: 0 });
  // The highest tile of the map and its neighbours: the camera looks at it from the side, so a ray on the plane
  // y = 0 would land several tiles off.
  const top = await page.evaluate(() => {
    let best = { x: 0, y: 0, h: -1 };
    for (let y = 4; y < 60; y++) {
      for (let x = 4; x < 60; x++) {
        const h = window.__city!.getTile(x, y)!.elevation;
        if (h > best.h) best = { x, y, h };
      }
    }
    return best;
  });
  expect(top.h).toBeGreaterThan(80);
  for (const zoom of [14, 30]) {
    await aimAt(page, top, zoom);
    await waitForCameraIdle(page);
    for (const [dx, dy] of [[0, 0], [2, 0], [0, 2], [-2, -1], [3, -3]] as const) await hoverTile(page, { x: top.x + dx, y: top.y + dy });
  }
  await page.screenshot({ path: 'test-results/shots/terrain-hills.png' });
  expect(errors).toEqual([]);
});

test('every preset draws without console errors', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  for (const preset of ['hills', 'coast', 'river', 'lakes']) {
    await gotoGame(page, { seed: 1, size: 64, preset, speed: 0, autosave: 0 });
    await settleChunks(page);
    await page.screenshot({ path: `test-results/shots/terrain-${preset}-64.png` });
  }
  expect(errors).toEqual([]);
});
