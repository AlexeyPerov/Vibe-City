import { expect, test, type Page } from '@playwright/test';
import { TOOL_FAMILY_IDS } from '../../src/game/tools/registry.ts';
import {
  aimAt,
  clickTile,
  collectConsoleErrors,
  funds,
  gotoGame,
  highwayFrame,
  hoverTile,
  mapCoverage,
  NEW_PLAYER,
  parseMoney,
  preview,
  selectFamilyTool,
  selectTool,
  selectZoneDensity,
  snapshot,
  startDrag,
  tileInfo,
  type Tile,
} from './helpers.ts';

// Build tools of proto-2 (P2-09) and the family palettes of proto-3 (P3-13): the density picker keys and
// the density brush, the education, parks and waste families, landfill zoning, a landfill that still holds waste, the New City fires option and
// the toolbar layout. Like a player: the toolbar, the palettes, the keys and the mouse on the map; the
// debug API only aims, reads state and places the camera. Paused games: a release applies at once.

test.use({ viewport: { width: 1280, height: 800 } });

async function tooltipCost(page: Page): Promise<number> {
  const cost = page.getByTestId('tool-cost');
  await expect(cost).toBeVisible();
  return parseMoney(await cost.textContent());
}

const simOptions = (page: Page) => page.evaluate(() => window.__city!.getSim());

test('services, parks and waste plants: palettes and keys, the preview at the cursor, the click pays the preview', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { seed: 7, speed: 0, autosave: 0 });
  const at = await highwayFrame(page);

  // The education family (P3-13): one toolbar button, its kinds with price and upkeep in a palette above.
  await expect(page.getByTestId('tool-palette-education')).toHaveCount(0);
  await selectFamilyTool(page, 'education', 'place-primary_school');
  await expect(page.getByTestId('tool-place-primary_school')).toContainText('$300');
  await expect(page.getByTestId('tool-place-primary_school')).toContainText('+$400/mo');
  const school = at(12, 2);
  await hoverTile(page, school);
  await expect.poll(async () => (await preview(page))?.cmd).toEqual({ type: 'placeBuilding', kind: 'primary_school', x: school.x, y: school.y });
  const p = (await preview(page))!;
  // A school works without a road, power and water (P3-07): nothing to warn about on a city without them.
  expect(p).toMatchObject({ severity: 'ok', issue: null, warnings: [] });
  expect(p.result.cost).toBe(300);
  expect(p.reach).not.toBeNull();
  const tooltip = page.getByTestId('tool-tooltip');
  await expect(tooltip).toContainText('+$400/month upkeep at 100% education funding');
  await expect(tooltip).toContainText('Teaches 500 pupils within 24 tiles of its centre');
  await expect(tooltip).not.toContainText('No spare power here now');
  await expect(tooltip).not.toContainText('No spare water here now');
  const cost = await tooltipCost(page);
  expect(cost).toBe(p.result.cost);
  const before = await funds(page);
  await page.mouse.down();
  await page.mouse.up();
  expect(before - (await funds(page))).toBe(cost);
  expect((await tileInfo(page, school)).buildingInfo).toMatchObject({ kind: 'primary_school', w: 2, h: 2, state: 'construction' });

  // Parks by key: K picks the family's tool, K again the next one; a plaza needs only a road.
  await page.keyboard.press('k');
  expect((await snapshot(page)).tool).toBe('place-park');
  await expect(page.getByTestId('tool-palette-parks')).toBeVisible();
  await page.keyboard.press('k');
  expect((await snapshot(page)).tool).toBe('place-playground'); // the next park of the palette (P3-13)
  await expect(page.getByTestId('tool-place-playground')).toHaveAttribute('aria-pressed', 'true');
  await selectFamilyTool(page, 'parks', 'place-plaza');
  const plaza = at(20, 2);
  await hoverTile(page, plaza);
  await expect.poll(async () => (await preview(page))?.cmd).toMatchObject({ kind: 'plaza', x: plaza.x, y: plaza.y });
  expect(await preview(page)).toMatchObject({ severity: 'ok', warnings: [] });
  // SC4 Res and Com of the plaza (P3-08): homes +25 fading out at 25 tiles, shops +60 at 15.
  await expect(tooltip).toContainText('Lifts homes +25 fading out at 25 tiles, shops +60 fading out at 15 tiles');
  const plazaCost = await tooltipCost(page);
  const beforePlaza = await funds(page);
  await page.mouse.down();
  await page.mouse.up();
  expect(beforePlaza - (await funds(page))).toBe(plazaCost);
  expect(plazaCost).toBe(210);

  // Waste by key: B — landfill first, then the recycling center; the education family remembers the school.
  await page.keyboard.press('b');
  expect((await snapshot(page)).tool).toBe('landfill');
  await page.keyboard.press('b');
  expect((await snapshot(page)).tool).toBe('place-recycling_center');
  await hoverTile(page, at(26, 2));
  await expect.poll(async () => (await preview(page))?.cmd).toMatchObject({ kind: 'recycling_center' });
  await expect(tooltip).toContainText("Takes 20% off the whole city's waste while there are at most 25,000 residents a centre");
  await page.keyboard.press('e');
  expect((await snapshot(page)).tool).toBe('place-primary_school');

  // Zoning density by key while a zone tool is active: = raises, - lowers.
  await selectTool(page, 'zone-r');
  await page.keyboard.press('=');
  await expect(page.getByTestId('zone-density-medium')).toHaveAttribute('aria-pressed', 'true');
  await startDrag(page, at(30, 1), at(31, 2));
  await expect.poll(async () => (await preview(page))?.okTiles.length).toBe(4);
  expect((await preview(page))!.result.cost).toBe(4 * 20); // medium: $20 a tile (SC4, P3-01)
  const beforeZone = await funds(page);
  await page.mouse.up();
  expect(beforeZone - (await funds(page))).toBe(80);
  expect(await tileInfo(page, at(30, 1))).toMatchObject({ zone: 1, density: 2 });
  await page.keyboard.press('-');
  await expect(page.getByTestId('zone-density-low')).toHaveAttribute('aria-pressed', 'true');
  // A synthetic key event without `code` (some automation tools send only `key`): the key decides (P2-D42).
  const keyOnly = (key: string) => page.evaluate((k) => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })), key);
  await keyOnly('=');
  await expect(page.getByTestId('zone-density-medium')).toHaveAttribute('aria-pressed', 'true');
  await keyOnly('+');
  await expect(page.getByTestId('zone-density-high')).toHaveAttribute('aria-pressed', 'true');
  await keyOnly('-');
  await expect(page.getByTestId('zone-density-medium')).toHaveAttribute('aria-pressed', 'true');
  await keyOnly('-');
  await expect(page.getByTestId('zone-density-low')).toHaveAttribute('aria-pressed', 'true');
  expect((await snapshot(page)).tool).toBe('zone-r');
  expect(errors).toEqual([]);
});

test('a building dearer than the funds: the price in red at the cursor, the click builds nothing (e2e-start)', async ({ page }) => {
  // No fixture is short of $25,000 any more (the demo city keeps ~$200,000 since P3-10's cheaper power): the starter
  // town (~$68,700) buys waste-to-energy plants ($25,000) with the mouse until one more is more than it has.
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { load: 'fixture:e2e-start', speed: 0, autosave: 0 });
  // Free, unzoned 4×4 squares with a road in reach, apart from each other (reading the map only to aim the mouse).
  const sites = await page.evaluate(() => {
    const c = window.__city!;
    const n = c.getSnapshot().mapSize;
    const taken = new Set<number>();
    const out: { x: number; y: number }[] = [];
    for (let y = 0; y <= n - 4; y++) {
      for (let x = 0; x <= n - 4; x++) {
        const cells = [];
        let free = true;
        for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 4; dx++) {
          cells.push(c.getTile(x + dx, y + dy)!);
          if (taken.has((y + dy) * n + x + dx)) free = false;
        }
        // A power line holds its tile too (P4-01).
        if (!free || !cells.every((t) => t.building === 0 && t.road === 0 && t.zone === 0 && t.powerLine === 0) || !cells.some((t) => t.access === 1)) continue;
        for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 4; dx++) taken.add((y + dy) * n + x + dx);
        out.push({ x, y });
      }
    }
    return out;
  });
  await selectFamilyTool(page, 'waste', 'place-waste_to_energy');
  let k = 0;
  while ((await funds(page)) >= 25_000) {
    expect(k, 'a free 4×4 in e2e-start').toBeLessThan(sites.length - 1);
    const spot = sites[k++]!;
    await aimAt(page, spot);
    await hoverTile(page, spot);
    await expect.poll(async () => (await preview(page))?.cmd).toMatchObject({ type: 'placeBuilding', kind: 'waste_to_energy', ...spot });
    await expect.poll(async () => (await preview(page))?.severity).toBe('ok');
    const price = (await preview(page))!.result.cost;
    const had = await funds(page);
    await clickTile(page, spot);
    await expect.poll(() => funds(page)).toBe(had - price);
  }
  const site = sites[k]!;
  const before = await funds(page);
  await aimAt(page, site);
  await hoverTile(page, site);
  await expect.poll(async () => (await preview(page))?.cmd).toMatchObject({ type: 'placeBuilding', kind: 'waste_to_energy', ...site });
  await expect.poll(async () => (await preview(page))?.issue).toBe('insufficient_funds');
  const cost = (await preview(page))!.result.cost;
  expect(cost).toBe(25_000);
  expect(before).toBeLessThan(cost);
  const tooltip = page.getByTestId('tool-tooltip');
  await expect(tooltip).toHaveAttribute('data-tone', 'error');
  await expect(tooltip).toContainText('Not enough money');
  await expect(page.getByTestId('tool-cost')).toHaveText('$25,000');
  await page.mouse.down();
  await page.mouse.up();
  expect(await funds(page)).toBe(before);
  expect((await tileInfo(page, site)).buildingInfo).toBeNull();
  expect(errors).toEqual([]);
});

test('landfill zoning: price, upkeep and room before the release; too big for the funds is refused, nothing paid', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { seed: 7, speed: 0, autosave: 0 });
  const at = await highwayFrame(page);
  await selectFamilyTool(page, 'waste', 'landfill');
  await startDrag(page, at(40, 1), at(42, 2));
  await expect.poll(async () => (await preview(page))?.okTiles.length).toBe(6);
  const p = (await preview(page))!;
  expect(p.cmd).toMatchObject({ type: 'zoneLandfill' });
  expect(p.result.cost).toBe(6 * 50); // $50 a tile (SC4, P3-01)
  const tooltip = page.getByTestId('tool-tooltip');
  await expect(tooltip).toContainText('+$60/month upkeep at 100% waste funding');
  await expect(tooltip).toContainText('Holds 1,800 units, takes 300 a month'); // 300 a tile (SC4, P3-09)
  const before = await funds(page);
  await page.mouse.up();
  expect(before - (await funds(page))).toBe(300);
  expect((await tileInfo(page, at(41, 2))).zone).toBe(4);

  // Choosing the tool is free with any funds; a rectangle costing more than the funds is refused whole:
  // the whole map, corner to corner (~4,000 tiles at $50 is more than the $100,000 start). Few steps: every
  // one re-validates thousands of tiles.
  const rich = await funds(page);
  // The waste map the tool opened covers the map's west corner: close its legend, as a player would.
  await page.getByTestId('overlay-legend').getByRole('button', { name: 'Hide the overlay' }).click();
  await expect(page.getByTestId('overlay-legend')).toHaveCount(0);
  await startDrag(page, { x: 0, y: 0 }, { x: 63, y: 63 }, 3);
  await expect.poll(async () => (await preview(page))?.issue).toBe('insufficient_funds');
  expect((await preview(page))!.result.cost).toBeGreaterThan(rich);
  await expect(tooltip).toHaveAttribute('data-tone', 'error');
  await page.mouse.up();
  expect(await funds(page)).toBe(rich);
  expect((await tileInfo(page, at(10, 10))).zone).toBe(0);
  expect(errors).toEqual([]);
});

test('a landfill holding waste: bulldoze, dezone, road, zones, buildings and the density brush all leave it', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { load: 'fixture:demo-64', speed: 0, autosave: 0 });
  const held = await page.evaluate(() => {
    const c = window.__city!;
    const { width } = { width: c.getSnapshot().mapSize };
    const cell = c.getSim().waste.landfill.find((l) => l.stored > 0)!;
    return { x: cell.tile % width, y: Math.floor(cell.tile / width), stored: cell.stored, tile: cell.tile };
  });
  expect(held.stored).toBeGreaterThan(0);
  await page.evaluate(([x, y]) => window.__city!.setCamera({ zoom: 24, x: x!, y: y! + 2 }), [held.x, held.y]);
  const tile: Tile = { x: held.x, y: held.y };
  const before = await funds(page);
  const storedNow = async () => (await simOptions(page)).waste.landfill.find((l) => l.tile === held.tile)?.stored;

  const tries: [string, () => Promise<void>, string][] = [
    ['bulldoze', () => selectTool(page, 'bulldoze'), 'landfill_not_empty'],
    ['dezone', () => selectTool(page, 'dezone'), 'landfill_not_empty'],
    ['road', () => selectTool(page, 'road'), 'landfill_not_empty'],
    ['zone-r', () => selectTool(page, 'zone-r'), 'landfill_not_empty'],
    ['police', () => selectFamilyTool(page, 'police', 'place-police_station'), 'landfill_not_empty'],
    ['power', () => selectTool(page, 'place-coal_plant'), 'landfill_not_empty'],
    ['density', () => selectTool(page, 'density'), 'special_zone'],
  ];
  for (const [what, pick, issue] of tries) {
    await pick();
    await hoverTile(page, tile);
    await expect.poll(async () => (await preview(page))?.issue, { message: what }).toBe(issue);
    if (issue === 'landfill_not_empty') {
      await expect(page.getByTestId('tool-tooltip')).toContainText('The landfill still holds waste');
    }
    await page.mouse.down();
    await page.mouse.up();
    expect((await tileInfo(page, tile)).zone, what).toBe(4);
    expect(await storedNow(), what).toBe(held.stored);
  }
  expect(await funds(page)).toBe(before);
  expect(errors).toEqual([]);
});

test('density brush: a click takes a whole 2×2, part of one is explained and skipped, buildings stay', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { load: 'fixture:demo-64', speed: 0, autosave: 0 });
  // A 2×2 home or shop on high density with a built 1×1 lot of the same density on its left.
  const found = await page.evaluate(() => {
    const c = window.__city!;
    const n = c.getSnapshot().mapSize;
    for (let y = 0; y < n; y++) {
      for (let x = 1; x < n; x++) {
        const b = c.getTile(x, y)!.buildingInfo;
        if (!b || b.w !== 2 || b.x !== x || b.y !== y || !['R', 'C'].includes(b.kind) || b.state !== 'active') continue;
        const left = c.getTile(x - 1, y)!;
        const lb = left.buildingInfo;
        // The drag below covers the left column of the 2×2 and the two tiles left of it: no other 2×2 there.
        const below = c.getTile(x - 1, y + 1)!.buildingInfo;
        if (below && below.w !== 1) continue;
        if (left.density === 3 && lb?.w === 1 && lb.level >= 2) return { big: b, left: { x: x - 1, y }, house: { id: lb.id, level: lb.level } };
      }
    }
    return null;
  });
  expect(found, 'a 2×2 with a built neighbour').not.toBeNull();
  const { big, left, house } = found!;
  await page.evaluate(([x, y]) => window.__city!.setCamera({ zoom: 20, x: x!, y: y! }), [big.x, big.y]);

  await page.keyboard.press('5');
  expect((await snapshot(page)).tool).toBe('density');
  await expect(page.getByTestId('zone-density')).toBeVisible(); // the brush shares the picker
  await selectZoneDensity(page, 'low');

  // Drag over the left neighbour and one column of the 2×2.
  await startDrag(page, left, { x: big.x, y: big.y + 1 });
  await expect.poll(async () => (await preview(page))?.reasons).toContain('partial_footprint');
  const partial = (await preview(page))!;
  expect(partial.outlines).toEqual([{ x: big.x, y: big.y, w: 2, h: 2 }]);
  const tooltip = page.getByTestId('tool-tooltip');
  await expect(tooltip).toContainText('A 2×2 building changes density only as a whole');
  await expect(tooltip).toContainText('Lower density: buildings stay as they are; new growth only up to stage 1');
  await expect(tooltip).toContainText('above that: kept, but no longer grow');
  const before = await funds(page);
  await page.mouse.up();
  expect(before - (await funds(page))).toBe(partial.result.cost);
  expect((await tileInfo(page, left)).density).toBe(1);
  expect((await tileInfo(page, big)).density).toBe(3); // skipped
  expect((await tileInfo(page, left)).buildingInfo).toMatchObject({ id: house.id, level: house.level, state: 'active' }); // kept above its new limit

  // A click on one tile of the 2×2 aims at its whole footprint.
  const corner = { x: big.x + 1, y: big.y + 1 };
  await hoverTile(page, corner);
  await expect.poll(async () => (await preview(page))?.okTiles.length).toBe(4);
  const whole = (await preview(page))!;
  expect(whole.outline).toEqual({ x: big.x, y: big.y, w: 2, h: 2 });
  const beforeClick = await funds(page);
  await clickTile(page, corner);
  expect(beforeClick - (await funds(page))).toBe(whole.result.cost);
  expect(whole.result.cost).toBe(4 * 10); // low: $10 a tile
  for (const t of [big, corner]) expect((await tileInfo(page, t)).density).toBe(1);
  // The building is the same: id, stage and size kept above the new limit.
  expect((await tileInfo(page, corner)).buildingInfo).toMatchObject({ id: big.id, level: big.level, w: 2, state: 'active' });
  expect(errors).toEqual([]);
});

test('New City: the local fires option is kept in the created city and its save', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { seed: 7, speed: 0, autosave: 0 });
  await page.getByTestId('open-new-city').click();
  const fires = page.getByTestId('new-city-fires');
  await expect(fires).toBeChecked(); // on by default
  await fires.uncheck();
  await page.getByTestId('new-city-name').fill('Calmville');
  await page.getByTestId('new-city-create').click();
  await expect(page.getByTestId('new-city-dialog')).toHaveCount(0);
  expect((await simOptions(page)).options.localFires).toBe(false);
  expect((await simOptions(page)).firesAllowed).toBe(false);

  // Saved and loaded back: still off.
  const slot = `fires-${test.info().workerIndex}-${Date.now().toString(36)}`;
  await page.getByTestId('open-save-load').click();
  await page.getByTestId('save-name').fill(slot);
  await page.getByTestId('save-submit').click();
  await expect(page.getByTestId('save-status')).toHaveText(`Saved as “${slot}”`);
  await page.keyboard.press('Escape');
  await page.getByTestId('open-new-city').click();
  await expect(page.getByTestId('new-city-fires')).toBeChecked(); // a new dialog starts on again
  await page.getByTestId('new-city-create').click();
  expect((await simOptions(page)).options.localFires).toBe(true);
  await page.getByTestId('open-save-load').click();
  await page.getByTestId(`save-load-${slot}`).click();
  await expect(page.getByTestId('save-load-dialog')).toHaveCount(0);
  expect((await snapshot(page)).name).toBe('Calmville');
  expect((await simOptions(page)).options.localFires).toBe(false);
  await page.getByTestId('open-save-load').click();
  await page.getByTestId(`save-delete-${slot}`).click();
  await page.getByTestId(`save-delete-confirm-${slot}`).click();
  await expect(page.getByTestId(`save-row-${slot}`)).toHaveCount(0);
  expect(errors).toEqual([]);
});

const overlap = (a: { x: number; y: number; width: number; height: number }, b: typeof a): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

// A new player's browser: the first steps checklist (P2-D49) heads the right column and is measured too.
test.describe('layout', () => {
  test.use({ storageState: NEW_PLAYER });

  // The screen centre and at least `free` of the window keep showing the map (UX review Medium 7).
  for (const size of [
    { width: 1024, height: 640, free: 0.58 },
    { width: 1280, height: 800, free: 0.7 },
    { width: 1366, height: 768, free: 0.7 },
  ]) {
    test(`layout at ${size.width}×${size.height}: the toolbar, its palettes and the first steps keep off the other panels`, async ({ page }) => {
      await page.setViewportSize(size);
      const errors = collectConsoleErrors(page);
      await gotoGame(page, { seed: 7, speed: 0, autosave: 0 });
      const boxes = (ids: string[]) =>
        page.evaluate((list) => {
          const rect = (el: Element | null | undefined, what: string) => {
            if (!el) throw new Error(`${what} is not on screen`);
            const r = el.getBoundingClientRect();
            return { what, x: r.x, y: r.y, width: r.width, height: r.height };
          };
          const cards = document.querySelectorAll('.top .hud-panel');
          return [rect(cards[0], 'top card 1'), rect(cards[1], 'top card 2'), ...list.map((id) => rect(document.querySelector(`[data-testid="${id}"]`), id))];
        }, ids);
      const check = async (panels: Awaited<ReturnType<typeof boxes>>) => {
        for (let i = 0; i < panels.length; i++) {
          for (let j = i + 1; j < panels.length; j++) {
            expect(overlap(panels[i]!, panels[j]!), `${panels[i]!.what} and ${panels[j]!.what}`).toBe(false);
          }
        }
        const c = await mapCoverage(page);
        expect(c.centre, 'the screen centre shows the map').toBe(true);
        expect(c.free, 'the share of the window that shows the map').toBeGreaterThanOrEqual(size.free);
      };
      await expect(page.getByTestId('first-steps')).toBeVisible();
      // Inspecting a tile: the info panel and the toolbar side by side, the checklist (only its next step) above.
      await clickTile(page, { x: 32, y: 44 });
      await expect(page.getByTestId('info-panel')).toBeVisible();
      await expect(page.getByTestId('first-steps')).toHaveAttribute('data-compact', 'true');
      await check(await boxes(['toolbar', 'demand-bars', 'overlay-toggle', 'info-panel', 'first-steps']));
      // Each palette and the density picker above the toolbar; the whole checklist again (no selection).
      for (const family of TOOL_FAMILY_IDS) {
        await page.getByTestId(`tool-family-${family}`).click();
        await expect(page.getByTestId('first-steps')).toHaveAttribute('data-compact', 'false');
        await check(await boxes(['toolbar', `tool-palette-${family}`, 'demand-bars', 'overlay-toggle', 'overlay-legend', 'first-steps']));
      }
      await page.keyboard.press('5');
      await check(await boxes(['toolbar', 'zone-density', 'demand-bars', 'overlay-toggle', 'first-steps']));
      await page.screenshot({ path: `test-results/shots/build-tools-${size.width}x${size.height}.png` });
      expect(errors).toEqual([]);
    });
  }
});
