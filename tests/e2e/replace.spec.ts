import { expect, test, type Page } from '@playwright/test';
import {
  aimAt,
  collectConsoleErrors,
  funds,
  gotoGame,
  hoverTile,
  parseMoney,
  preview,
  selectFamilyTool,
  tileInfo,
  type Tile,
} from './helpers.ts';

// Parks and public buildings over zoned lots and buildings in one step (DECISIONS P2-D53), like a player
// in the starter town: a park on an empty zoned lot clears the zone for the park's price alone; a primary
// school (2×2 since proto-3; the fire station is 1×2 now) over the houses of a square (P5-02: lots of 1×1…1×3) is red with the reason and
// refused on a plain click; with Shift held the
// preview turns into the replace preview (demolition tiles, the total with the demolition, who loses
// their homes) and the Shift click replaces them. The debug API only aims and reads state. Paused
// (speed=0): a release applies at once.

test.use({ viewport: { width: 1280, height: 800 } });

/**
 * An empty zoned lot away from the map edge and a 2×2 square covered by stage-1 houses (reading the map to aim only).
 * P5-02: houses stand on lots (1×1…1×3), so the square holds two to four of them; `demolish` is what the bulldozer
 * charges for them ($10 a tile of a stage-1 lot).
 */
async function sites(page: Page): Promise<{ lot: Tile; block: Tile; houses: number[]; demolish: number }> {
  return page.evaluate(() => {
    const c = window.__city!;
    const n = c.getSnapshot().mapSize;
    let lot: { x: number; y: number } | null = null;
    let block: { x: number; y: number; houses: number[]; demolish: number } | null = null;
    for (let y = 2; y < n - 2; y++) {
      for (let x = 2; x < n - 2; x++) {
        const t = c.getTile(x, y)!;
        if (!lot && t.zone >= 1 && t.zone <= 3 && t.building === 0 && t.road === 0) lot = { x, y };
        const four = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([dx, dy]) => c.getTile(x + dx!, y + dy!)!);
        const under = four.map((f) => f.buildingInfo);
        if (block || !four.every((f) => f.road === 0) || !under.every((b) => b && b.kind === 'R' && b.stage === 1 && b.state === 'active')) continue;
        const houses = [...new Map(under.map((b) => [b!.id, b!])).values()];
        if (houses.length < 2) continue;
        block = { x, y, houses: houses.map((b) => b.id), demolish: houses.reduce((sum, b) => sum + 10 * b.w * b.h, 0) };
      }
    }
    if (!lot || !block) throw new Error('the starter town has an empty zoned lot and a square of houses');
    return { lot, block: { x: block.x, y: block.y }, houses: block.houses, demolish: block.demolish };
  });
}

test('a park on an empty zoned lot, a school over houses: refused without Shift, replaced with it', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { load: 'fixture:e2e-start', speed: 0, autosave: 0 });
  const { lot, block, houses, demolish } = await sites(page);
  const tooltip = page.getByTestId('tool-tooltip');

  // A small park straight onto a zoned lot: no dezoning first, the zone goes with it, the park's price only.
  await selectFamilyTool(page, 'parks', 'place-park');
  await aimAt(page, lot);
  await hoverTile(page, lot);
  await expect.poll(async () => (await preview(page))?.cmd).toEqual({ type: 'placeBuilding', kind: 'park', x: lot.x, y: lot.y });
  expect(await preview(page)).toMatchObject({ severity: 'ok', issue: null, demolishTiles: [] });
  await expect(tooltip).toContainText('Clears the zone of 1 lot');
  expect(parseMoney(await page.getByTestId('tool-cost').textContent())).toBe(40); // SC4 Small Park Green
  const beforePark = await funds(page);
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(() => funds(page)).toBe(beforePark - 40);
  const park = await tileInfo(page, lot);
  expect(park.zone).toBe(0);
  expect(park.buildingInfo).toMatchObject({ kind: 'park', state: 'construction' });

  // A primary school over four houses: red, the reason says how to replace them and what it adds.
  await selectFamilyTool(page, 'education', 'place-primary_school');
  await aimAt(page, block);
  await hoverTile(page, block);
  await expect.poll(async () => (await preview(page))?.issue).toBe('buildings_in_way');
  expect((await preview(page))!.badTiles).toHaveLength(4);
  await expect(tooltip).toHaveAttribute('data-tone', 'error');
  await expect(page.getByTestId('tool-reason')).toHaveText(`${houses.length} buildings in the way: hold Shift to replace them (+$${demolish} to demolish)`);
  const before = await funds(page);
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByTestId('tool-reason')).toHaveText('Buildings in the way: hold Shift to replace them');
  expect(await funds(page)).toBe(before);
  const under = await Promise.all([0, 1, 2, 3].map(async (k) => (await tileInfo(page, { x: block.x + (k % 2), y: block.y + Math.floor(k / 2) })).building));
  expect([...new Set(under)].sort()).toEqual([...houses].sort());

  // Shift held over the same spot: the replace preview — demolition tiles, the total and who loses what.
  await page.keyboard.down('Shift');
  await expect.poll(async () => (await preview(page))?.cmd).toEqual({ type: 'placeBuilding', kind: 'primary_school', x: block.x, y: block.y, replace: true });
  const p = (await preview(page))!;
  expect(p).toMatchObject({ severity: 'ok', issue: null, badTiles: [], okTiles: [] });
  expect(p.demolishTiles.length).toBe(demolish / 10); // every tile of the houses, also those outside the school
  expect(p.result.cost).toBe(300 + demolish); // SC4 Elementary School + the stage-1 houses at $10 a tile
  await expect(page.getByTestId('tool-demolish')).toContainText(`Demolishes ${houses.length} buildings (+$${demolish})`);
  await expect(page.getByTestId('tool-cost')).toHaveText(`$${300 + demolish}`);
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect.poll(() => funds(page)).toBe(before - 300 - demolish);
  const school = await tileInfo(page, block);
  expect(school.buildingInfo).toMatchObject({ kind: 'primary_school', x: block.x, y: block.y, state: 'construction' });
  expect(school.zone).toBe(0);
  for (let k = 0; k < 4; k++) {
    const t = await tileInfo(page, { x: block.x + (k % 2), y: block.y + Math.floor(k / 2) });
    expect(houses).not.toContain(t.building);
  }

  // The replacement cannot be undone: the button says why.
  const undo = page.getByTestId('undo');
  await expect(undo).toContainText("can't");
  expect(await undo.getAttribute('data-tip')).toContain(
    `Can't undo the primary school at ${block.x}, ${block.y}: buildings were demolished to make room for it`,
  );

  // Shift + click is in the Controls window.
  await page.keyboard.press('F1');
  await expect(page.getByTestId('controls-dialog')).toContainText('Shift + click with a building');
  expect(errors).toEqual([]);
});
