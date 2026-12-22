import { expect, test, type Page } from '@playwright/test';
import {
  advance,
  clickTile,
  collectConsoleErrors,
  dragTiles,
  funds,
  gotoGame,
  hash,
  highwayFrame,
  hoverTile,
  isStaticBuild,
  parseMoney,
  preview,
  screenOf,
  selectFamilyTool,
  selectTool,
  selectZoneDensity,
  settleChunks,
  snapshot,
  startDrag,
  tileInfo,
  view,
  waitForCameraIdle,
  waitForGame,
  type Tile,
} from './helpers.ts';

// The main scenario of the prototype (task.txt §10, PLAN §3 items 1–14 and 16), played like a player:
// the mouse on the map, the toolbar, the speed buttons, the budget, the Save / Load and New City
// dialogs. `window.__city` only aims the mouse (tile → screen), fast-forwards time (`step`) and reads
// state. Seed 7 on 64×64: the highway runs down column 29. The game is paused while building, so every
// command applies at once and the city grows the same way on every run.
//
// It runs twice: on the dev server (saves are files) and on the static build (`preview` project, saves
// in IndexedDB).
//
// PLAN §3 → steps below: 1 the game opens → 1; 2 a new city → 2; 3 a 3D isometric map → 3 (and the
// screenshots); 4 camera pan and zoom → 4; 5 roads and R/C/I zones → 5; 6 game time → 6; 7 buildings
// appear by themselves, 8 they develop with the conditions (power → builders of several kinds, P5-03), 9 population and economy
// change → 7–9; 10 income, expenses and taxes shape the budget, 11 a tax change with visible effects →
// 10–11 (upkeep lines in 7–9); 12 road access decides growth → 12; 13 removing what was built → 13;
// 14 save and restore after a reload → 14; 16 no errors → the console check at the end.

test.use({ viewport: { width: 1280, height: 800 } });

const ROAD_LENGTH = 10;
const GROWTH_TICKS = 2 * 360; // two game years
const TAX_TICKS = 3 * 30; // three months
const HIGH_ZONE_COST = 50; // BALANCE.money.zoneCost.high, per tile

/** Tiles of a rectangle between two corners. */
function tilesOf(a: Tile, b: Tile): Tile[] {
  const out: Tile[] = [];
  for (let y = Math.min(a.y, b.y); y <= Math.max(a.y, b.y); y++) {
    for (let x = Math.min(a.x, b.x); x <= Math.max(a.x, b.x); x++) out.push({ x, y });
  }
  return out;
}

async function buildingsOn(page: Page, tiles: Tile[]): Promise<number> {
  return page.evaluate((list) => list.filter((t) => window.__city!.getTile(t.x, t.y)!.building !== 0).length, tiles);
}

/** The tooltip's price (what the player sees next to the cursor). */
async function tooltipCost(page: Page): Promise<number> {
  const cost = page.getByTestId('tool-cost');
  await expect(cost).toBeVisible();
  return parseMoney(await cost.textContent());
}

test('main scenario: new city, camera, roads and zones, time, growth, taxes, road access, bulldozing, save and reload', async ({ page }) => {
  test.setTimeout(240_000); // P5-03: ~2.5 min under a full parallel run on software WebGL (it was ~1.6)
  const errors = collectConsoleErrors(page);

  await test.step('1. the game opens: a full-screen canvas, the HUD shows the date and the money', async () => {
    await gotoGame(page, { seed: 7, size: 64, autosave: 0 }); // speed 1: the clock runs
    await expect(page.locator('canvas#game')).toBeVisible();
    await expect(page.getByTestId('hud-funds')).toHaveText('$100,000');
    await expect(page.getByTestId('hud-date')).toHaveText(/^[A-Z][a-z]{2} \d{1,2}, 2000$/);
    await expect(page.getByTestId('hud-date')).not.toHaveText('Jan 1, 2000'); // time runs at 1x
    await page.getByTestId('speed-0').click(); // pause
    expect((await snapshot(page)).speed).toBe(0);
  });

  await test.step('2. a new city through the New City dialog: name, seed and size', async () => {
    const before = await snapshot(page);
    expect(before.tick).toBeGreaterThan(0);
    await page.getByTestId('open-new-city').click();
    const dialog = page.getByTestId('new-city-dialog');
    await expect(dialog).toBeVisible();
    await page.getByTestId('new-city-name').fill('Main Street');
    await page.getByTestId('new-city-seed').fill('7');
    await dialog.locator('label', { has: page.getByTestId('new-city-size-64') }).click();
    await page.getByTestId('new-city-create').click();
    await expect(dialog).toHaveCount(0);
    expect(await snapshot(page)).toMatchObject({ name: 'Main Street', seed: 7, mapSize: 64, tick: 0, funds: 100_000, speed: 0 });
    await expect(page.getByTestId('city-name')).toHaveText('Main Street');
    await expect(page.getByTestId('hud-date')).toHaveText('Jan 1, 2000');
    await expect(page.getByTestId('hud-population')).toHaveText('0');
    await settleChunks(page);
  });

  // 3. A 3D isometric map: the whole 64×64 diamond is on screen (2:1), drawn in a few draw calls.
  const at = await highwayFrame(page);
  await test.step('3. the isometric map fits the screen', async () => {
    const corners = await Promise.all([[0, 0], [63, 63], [0, 63], [63, 0]].map(([x, y]) => screenOf(page, { x: x!, y: y! })));
    const [left, right, top, bottom] = corners;
    expect((right!.x - left!.x) / (bottom!.y - top!.y)).toBeCloseTo(2, 1);
    expect((await page.evaluate(() => window.__city!.perf())).drawCalls).toBeGreaterThan(0);
  });

  await test.step('4. camera: RMB drag pans the view, the wheel zooms, and both come back', async () => {
    const start = await view(page);
    // Grab the map at a tile centre (the screen centre is a tile corner here) and drag it by (120, 70).
    const grip = { x: 30, y: 30 };
    const a = await screenOf(page, grip);
    const b = { x: a.x + 120, y: a.y + 70 };
    await page.mouse.move(a.x, a.y);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(a.x + 60, a.y + 35, { steps: 4 });
    await page.mouse.move(b.x, b.y, { steps: 4 });
    await page.mouse.up({ button: 'right' });
    const panned = await view(page);
    expect(Math.hypot(panned.target.x - start.target.x, panned.target.y - start.target.y)).toBeGreaterThan(2);
    expect(panned.zoom).toBeCloseTo(start.zoom, 6);
    expect(await page.evaluate(([x, y]) => window.__city!.screenToTile(x!, y!), [b.x, b.y])).toEqual(grip); // the map followed the pointer
    // Drag it back: the same view as before.
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(a.x + 60, a.y + 35, { steps: 4 });
    await page.mouse.move(a.x, a.y, { steps: 4 });
    await page.mouse.up({ button: 'right' });
    expect((await view(page)).target.x).toBeCloseTo(start.target.x, 3);
    expect((await view(page)).target.y).toBeCloseTo(start.target.y, 3);

    // The wheel at the screen centre zooms in (fewer tiles across the screen) and back out to the whole map.
    await page.mouse.move(640, 400);
    await page.mouse.wheel(0, -500);
    await expect.poll(async () => (await view(page)).zoom).toBeLessThan(start.zoom * 0.7);
    await waitForCameraIdle(page);
    await page.mouse.wheel(0, 1500);
    await expect.poll(async () => (await view(page)).zoom).toBeCloseTo(start.maxZoom, 3);
    await waitForCameraIdle(page);
    const back = await view(page);
    expect(back.target.x).toBeCloseTo(start.target.x, 1);
    expect(back.target.y).toBeCloseTo(start.target.y, 1);
  });

  const road = Array.from({ length: ROAD_LENGTH }, (_, k) => at(14, k + 1));
  const zoneR = tilesOf(at(11, 1), at(13, ROAD_LENGTH));
  // P5-02: industry by the highway (its logistics term keeps its lots at desirability 50), shops behind it.
  const zoneI = tilesOf(at(15, 1), at(17, 5));
  const zoneC = tilesOf(at(15, 6), at(17, ROAD_LENGTH));
  const plantSite = at(24, -4); // a 4×4 coal plant across the highway, far enough for its smoke to miss the homes
  const pumpSite = at(14, -2);
  const loneRoad = { from: at(50, 15), to: at(50, 24) }; // not connected to the highway
  const loneZone = tilesOf(at(51, 15), at(52, 24));

  await test.step('5. a road dragged from the highway costs exactly what the tooltip said', async () => {
    await selectTool(page, 'road');
    expect((await view(page)).grid).toBe(true);
    const before = await funds(page);
    await startDrag(page, at(14, 0), at(14, ROAD_LENGTH));
    await expect.poll(async () => (await preview(page))?.okTiles.length).toBe(ROAD_LENGTH);
    const p = (await preview(page))!;
    expect(p).toMatchObject({ phase: 'drag', badTiles: [] });
    await expect(page.getByTestId('tool-tooltip')).toContainText(`${ROAD_LENGTH} tiles`);
    const cost = await tooltipCost(page);
    expect(cost).toBe(p.result.cost);
    await page.mouse.up();
    expect(before - (await funds(page))).toBe(cost);
    for (const t of road) expect((await tileInfo(page, t)).road).toBe(1);
    expect((await tileInfo(page, at(14, ROAD_LENGTH + 1))).road).toBe(0);
  });

  await test.step('5. R, C and I zones at high density dragged as rectangles along the road; a power plant and a water pump by click', async () => {
    // Density (proto-2, P5-02): a new zone is low and grows up to stage 3; high lets the town grow to stage 8.
    await expect(page.getByTestId('zone-density')).toHaveCount(0);
    await selectTool(page, 'zone-r');
    await expect(page.getByTestId('zone-density-low')).toHaveAttribute('aria-pressed', 'true');
    await selectZoneDensity(page, 'high');
    for (const [tool, tiles, code] of [['zone-r', zoneR, 1], ['zone-c', zoneC, 2], ['zone-i', zoneI, 3]] as const) {
      await selectTool(page, tool);
      await expect(page.getByTestId('zone-density-high')).toHaveAttribute('aria-pressed', 'true'); // one choice for R, C and I
      const before = await funds(page);
      await startDrag(page, tiles[0]!, tiles.at(-1)!);
      await expect.poll(async () => (await preview(page))?.okTiles.length).toBe(tiles.length);
      const cost = await tooltipCost(page);
      expect(cost).toBe(tiles.length * HIGH_ZONE_COST);
      await page.mouse.up();
      expect(before - (await funds(page))).toBe(cost);
      for (const t of tiles) expect(await tileInfo(page, t)).toMatchObject({ zone: code, density: 3 });
    }
    for (const [tool, site, kind] of [['place-coal_plant', plantSite, 'coal_plant'], ['place-water_pump', pumpSite, 'water_pump']] as const) {
      await selectTool(page, tool);
      const before = await funds(page);
      await hoverTile(page, site);
      await expect.poll(async () => (await preview(page))?.severity).toBe('ok');
      const cost = await tooltipCost(page);
      await page.mouse.down();
      await page.mouse.up();
      expect(before - (await funds(page))).toBe(cost);
      expect((await tileInfo(page, site)).buildingInfo).toMatchObject({ kind, state: 'active' });
    }
    // Power goes by lines, buildings and zones, not along the highway (P4-01): a short line joins the plant's grid to
    // the zones and the pump.
    await selectFamilyTool(page, 'power', 'power-line');
    await dragTiles(page, at(23, -2), at(21, -2));
    expect((await tileInfo(page, at(22, -2))).powerLine).toBe(1);
    const s = await snapshot(page);
    expect(s.power.supply).toBeGreaterThan(0);
    expect(s.water.supply).toBeGreaterThan(0);
  });

  await test.step('12 (setup). a street with a zone that does not reach the highway', async () => {
    await selectTool(page, 'road');
    await dragTiles(page, loneRoad.from, loneRoad.to);
    await selectTool(page, 'zone-r');
    await dragTiles(page, loneZone[0]!, loneZone.at(-1)!);
    expect((await tileInfo(page, loneZone[0]!)).zone).toBe(1);
    expect((await tileInfo(page, loneRoad.from)).roadNet).toBeGreaterThan(1); // its own network, not the highway's
    await page.keyboard.press('Escape'); // back to inspect
  });

  let grown = await snapshot(page);
  await test.step('6. time: 3x with the speed button, then two game years fast-forwarded', async () => {
    await page.getByTestId('speed-3').click();
    await expect(page.getByTestId('speed-3')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => (await snapshot(page)).tick, { timeout: 20_000 }).toBeGreaterThan(30);
    await page.getByTestId('speed-0').click();
    const { tick, dateLabel } = await snapshot(page);
    expect(tick).toBeLessThan(GROWTH_TICKS);
    await expect(page.getByTestId('hud-date')).toHaveText(dateLabel);
    grown = await advance(page, GROWTH_TICKS - tick);
    expect(grown.tick).toBe(GROWTH_TICKS);
    await expect(page.getByTestId('hud-date')).toHaveText('Jan 1, 2002');
  });

  await test.step('7–9. buildings appear in the zones and develop; population and the economy change', async () => {
    const levels = grown.stats.buildingsByStage;
    for (const zone of ['R', 'C', 'I'] as const) {
      const total = Object.values(levels[zone]).reduce((a, b) => a + b, 0);
      expect(total, `${zone} buildings`).toBeGreaterThan(0);
    }
    // Every stage needs power: the plant made them possible. P5-03: builders of several kinds came, drawn by the demand
    // of each kind (a town of two years has fewer than the 300 of a kind that open stage 2).
    const kinds = Object.values(grown.stats.typePopulation).filter((n) => n > 0).length;
    expect(kinds).toBeGreaterThan(2);
    expect(grown.power.demand).toBeGreaterThan(0);
    expect(grown.population).toBeGreaterThan(0);
    await expect(page.getByTestId('hud-population')).toHaveText(grown.population.toLocaleString('en-US'));
    // The monthly budget moves the money: the last report has the upkeep of the roads, the plant and the pump.
    expect(grown.history.length).toBeGreaterThanOrEqual(12);
    expect(grown.lastMonth!.expenses).toMatchObject({ power: 250, water: 350 });
    expect(grown.lastMonth!.expenses.roads).toBeGreaterThan(0);
    expect(grown.lastMonth!.income.R).toBeGreaterThan(0);
    expect(new Set(grown.history.map((m) => m.population)).size).toBeGreaterThan(1);
    await expect(page.getByTestId('hud-funds')).toHaveText(`$${grown.funds.toLocaleString('en-US')}`);
    expect(await buildingsOn(page, [...zoneR, ...zoneC, ...zoneI])).toBeGreaterThan(20);
    await settleChunks(page);
    await page.screenshot({ path: `test-results/shots/main-scenario-city${isStaticBuild() ? '-build' : ''}.png` });
  });

  await test.step('10–11. the R tax slider to 15%: demand reads it at once, three months later housing demand is down, R income per resident up', async () => {
    const before = await snapshot(page);
    expect(before.demandWhy.zones.R.demandRate).toBe(9);
    await page.getByTestId('open-budget').click();
    await expect(page.getByTestId('budget-panel')).toBeVisible();
    await page.getByTestId('tax-R').fill('15');
    await expect(page.getByTestId('tax-rate-R')).toHaveText('15%');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('budget-panel')).toHaveCount(0);
    expect((await snapshot(page)).taxRates.R).toBe(15);

    const after = await advance(page, TAX_TICKS);
    expect(after.demandWhy.zones.R.demandRate).toBe(15); // a raise acts at once (P3-03)
    expect(after.demand.R).toBeLessThan(before.demand.R);
    const perResident = (m: NonNullable<typeof before.lastMonth>) => m.income.R / Math.max(1, m.population);
    expect(perResident(after.lastMonth!)).toBeGreaterThan(perResident(before.lastMonth!) * 1.4); // 15 / 9, less where homes grew
    await page.getByTestId('open-budget').click();
    await expect(page.getByTestId('tax-demand-R')).toContainText('demand sees 15%');
    await page.keyboard.press('Escape');
  });

  await test.step('12. the zone cut off from the highway stayed empty, and the inspector says why', async () => {
    expect(await buildingsOn(page, loneZone)).toBe(0);
    const lot = loneZone[3]!;
    await clickTile(page, lot);
    await expect(page.getByTestId('info-coords')).toHaveText(`Tile ${lot.x}, ${lot.y}`);
    // Off the network a lot has no power either (P3-08): the road comes first.
    await expect(page.getByTestId('growth-reason').first()).toHaveAttribute('data-code', 'road_not_connected');
    await expect(page.getByTestId('growth-reason').nth(1)).toHaveAttribute('data-code', 'no_power');
    await expect(page.getByTestId('growth-blockers')).toContainText('not connected to the highway');
    await page.keyboard.press('Escape');
  });

  await test.step('13. the bulldozer removes a building for the price in the tooltip', async () => {
    const house = await page.evaluate((tiles) => {
      for (const t of tiles) {
        const b = window.__city!.getTile(t.x, t.y)!.buildingInfo;
        if (b && b.kind === 'R' && b.w === 1 && b.state === 'active') return t;
      }
      return null;
    }, zoneR);
    expect(house, 'a house to bulldoze').not.toBeNull();
    await selectTool(page, 'bulldoze');
    const before = await funds(page);
    await hoverTile(page, house!);
    await expect.poll(async () => (await preview(page))?.result.cost ?? 0).toBeGreaterThan(0);
    const cost = await tooltipCost(page);
    await page.mouse.down();
    await page.mouse.up();
    expect((await tileInfo(page, house!)).buildingInfo).toBeNull();
    expect((await tileInfo(page, house!)).zone).toBe(1); // the zone stays
    expect(before - (await funds(page))).toBe(cost);
    await page.keyboard.press('Escape');
  });

  await test.step('14. Save in the dialog, reload the page, Load: the same city, bit for bit', async () => {
    const slot = `main-${test.info().workerIndex}-${Date.now().toString(36)}`;
    const saved = await snapshot(page);
    const expected = await hash(page);
    await page.getByTestId('open-save-load').click();
    await expect(page.getByTestId('storage-mode')).toContainText(isStaticBuild() ? 'Browser storage' : 'Files');
    await page.getByTestId('save-name').fill(slot);
    await page.getByTestId('save-submit').click();
    await expect(page.getByTestId('save-status')).toHaveText(`Saved as “${slot}”`);
    await page.keyboard.press('Escape');

    await page.reload(); // ?seed=7: a fresh city, not the saved one, and the clock runs at 1x again
    await waitForGame(page);
    await page.getByTestId('speed-0').click(); // pause, so nothing moves between Load and the comparison
    expect((await snapshot(page)).speed).toBe(0);
    expect((await snapshot(page)).tick).toBeLessThan(saved.tick);
    expect(await hash(page)).not.toBe(expected);

    await page.getByTestId('open-save-load').click();
    await expect(page.getByTestId(`save-row-${slot}`)).toContainText('Main Street');
    await page.getByTestId(`save-load-${slot}`).click();
    await expect(page.getByTestId('save-load-dialog')).toHaveCount(0);
    expect(await hash(page)).toBe(expected);
    await expect(page.getByTestId('city-name')).toHaveText('Main Street');
    await expect(page.getByTestId('hud-date')).toHaveText(saved.dateLabel);
    await expect(page.getByTestId('hud-funds')).toHaveText(`$${saved.funds.toLocaleString('en-US')}`);
    await expect(page.getByTestId('hud-population')).toHaveText(saved.population.toLocaleString('en-US'));

    // Tidy up the slot (dev saves of the e2e run live in test-results/e2e-saves).
    await page.getByTestId('open-save-load').click();
    await page.getByTestId(`save-delete-${slot}`).click();
    await page.getByTestId(`save-delete-confirm-${slot}`).click();
    await expect(page.getByTestId(`save-row-${slot}`)).toHaveCount(0);
    await page.keyboard.press('Escape');
  });

  await test.step('3. a closer look at the town (screenshot for the visual review)', async () => {
    const town = await screenOf(page, at(14, 5));
    await page.mouse.move(town.x, town.y);
    await page.mouse.wheel(0, -1200);
    await expect.poll(async () => (await view(page)).zoom).toBeLessThan(20);
    await waitForCameraIdle(page);
    await settleChunks(page);
    await page.screenshot({ path: `test-results/shots/main-scenario-town${isStaticBuild() ? '-build' : ''}.png` });
  });

  // 16. No errors in the console during the whole scenario (reload included).
  expect(errors).toEqual([]);
});
