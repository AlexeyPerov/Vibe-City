import { expect, test, type Page } from '@playwright/test';
import {
  aimAt,
  collectConsoleErrors,
  dragTiles,
  funds,
  gotoGame,
  highwayFrame,
  hoverTile,
  preview,
  screenOf,
  selectFamilyTool,
  selectZoneDensity,
  snapshot,
  startDrag,
  tileInfo as tileAt,
  waitForCameraIdle,
} from './helpers.ts';

// Build tools (T04): mouse drags with hotkeys, previews that match what gets applied, red tiles for
// issues, the cost tooltip, cancelling, and no mesh churn while dragging. Paused game (speed=0):
// a released command applies immediately.

test.use({ viewport: { width: 1280, height: 800 } });

async function boot(page: Page): Promise<string[]> {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { seed: 7, speed: 0 });
  return errors;
}

const meshes = (page: Page) => page.evaluate(() => window.__city!.perf().meshes);

/** Funds of a new city (BALANCE.economy.startingFunds, P3-00). */
const START_FUNDS = 100_000;

test('road from the highway by mouse drag: preview cost equals the charge, no new meshes', async ({ page }) => {
  const errors = await boot(page);
  const at = await highwayFrame(page);
  await page.keyboard.press('r');
  expect(await page.evaluate(() => window.__city!.getSnapshot().tool)).toBe('road');
  expect(await page.evaluate(() => window.__city!.view().grid)).toBe(true);

  const start = at(20, 0); // on the highway: free
  const end = at(20, 8);
  const meshesBefore = await meshes(page);
  await startDrag(page, start, at(20, 3));
  expect(await meshes(page)).toBe(meshesBefore);
  const b = await screenOf(page, end);
  await page.mouse.move(b.x, b.y, { steps: 10 });
  await expect.poll(async () => (await preview(page))?.okTiles.length).toBe(8);
  expect(await meshes(page)).toBe(meshesBefore);

  const p = (await preview(page))!;
  expect(p.phase).toBe('drag');
  expect(p.cmd.type).toBe('buildRoad');
  expect(p.result.cost).toBe(80);
  expect(p.badTiles).toEqual([]);
  const tooltip = page.getByTestId('tool-tooltip');
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText('$80');
  await expect(tooltip).toContainText('8 tiles');

  const before = await funds(page);
  await page.mouse.up();
  expect(before - (await funds(page))).toBe(p.result.cost);
  for (let k = 1; k <= 8; k++) expect((await tileAt(page, at(20, k))).road).toBe(1);
  expect((await tileAt(page, at(20, 9))).road).toBe(0);
  expect(await meshes(page)).toBe(meshesBefore);
  expect(errors).toEqual([]);
});

test('zone next to and over a road: road tiles are red, the rest is zoned for the previewed cost', async ({ page }) => {
  const errors = await boot(page);
  const at = await highwayFrame(page);
  await page.evaluate((path) => window.__city!.dispatch({ type: 'buildRoad', path }), [1, 2, 3, 4, 5, 6].map((k) => at(20, k)));

  await page.keyboard.press('1');
  await startDrag(page, at(18, 2), at(22, 5));
  await expect.poll(async () => (await preview(page))?.badTiles.length).toBe(4);
  const p = (await preview(page))!;
  const onRoad = p.result.issues.find((i) => i.code === 'on_road');
  expect(p.badTiles).toEqual(onRoad?.tiles);
  expect(p.issue).toBe('on_road');
  expect(p.okTiles).toHaveLength(16);
  const tooltip = page.getByTestId('tool-tooltip');
  await expect(tooltip).toHaveAttribute('data-tone', 'partial');
  await expect(tooltip).toContainText('$160'); // 16 tiles at $10 (low, SC4)
  await expect(tooltip).toContainText('Zones cannot go on roads');
  await page.screenshot({ path: 'test-results/shots/tools-zone-red.png' });

  const before = await funds(page);
  await page.mouse.up();
  expect(before - (await funds(page))).toBe(p.result.cost);
  expect((await tileAt(page, at(19, 3))).zone).toBe(1);
  expect((await tileAt(page, at(20, 3))).zone).toBe(0);
  expect((await tileAt(page, at(20, 3))).road).toBe(1);

  // Bulldoze part of the road; the highway refuses.
  await page.keyboard.press('x');
  await startDrag(page, at(20, 5), at(20, 6));
  await expect.poll(async () => (await preview(page))?.okTiles.length).toBe(2);
  await page.mouse.up();
  expect((await tileAt(page, at(20, 5))).road).toBe(0);
  expect((await tileAt(page, at(20, 4))).road).toBe(1);
  const hw = await screenOf(page, at(30, 0));
  await page.mouse.move(hw.x, hw.y);
  await expect.poll(async () => (await preview(page))?.issue).toBe('highway_protected');
  expect((await preview(page))!.badTiles).toHaveLength(1);
  expect(errors).toEqual([]);
});

test('zone beyond road reach: amber lots and a counted warning, still zoned and charged; next to a road none', async ({ page }) => {
  const errors = await boot(page);
  const at = await highwayFrame(page);
  const size = (await page.evaluate(() => window.__city!.getSnapshot())).mapSize;
  const index = (t: { x: number; y: number }) => t.y * size + t.x;
  const tooltip = page.getByTestId('tool-tooltip');
  const warnings = page.getByTestId('tool-warning');

  // Two rows within 3 tiles of the highway, two beyond: 4 green, 4 amber, all 8 zoned for $80.
  await page.keyboard.press('1');
  await startDrag(page, at(20, 2), at(21, 5));
  await expect.poll(async () => (await preview(page))?.warnTiles.length).toBe(4);
  const p = (await preview(page))!;
  const far = [at(20, 4), at(21, 4), at(20, 5), at(21, 5)].map(index).sort((a, b) => a - b);
  expect([...p.warnTiles].sort((a, b) => a - b)).toEqual(far);
  expect(p.okTiles).toHaveLength(4);
  expect(p.okTiles.some((i) => far.includes(i))).toBe(false);
  expect(p).toMatchObject({ severity: 'ok', issue: null, badTiles: [] });
  expect(p.result.cost).toBe(80);
  await expect(tooltip).toHaveAttribute('data-tone', 'partial');
  await expect(tooltip).toContainText('$80');
  await expect(tooltip).toContainText('8 tiles');
  // The new map has no power plant: the four lots by the highway are told so too (a line, not amber; P3-08).
  await expect(warnings).toHaveText([
    '4 tiles have no road to the highway within 3 tiles: they will not develop until one is built',
    '4 tiles have no power yet: nothing is built until a power plant or a power line is within 4 tiles of the zone',
  ]);
  await page.screenshot({ path: 'test-results/shots/tools-zone-no-road.png' });
  const before = await funds(page);
  await page.mouse.up();
  expect(before - (await funds(page))).toBe(p.result.cost);
  for (const t of [at(20, 2), at(21, 3), at(20, 4), at(21, 5)]) expect((await tileAt(page, t)).zone).toBe(1);

  // A road that does not reach the highway: the lots next to it are told apart.
  await page.keyboard.press('r');
  await dragTiles(page, at(30, 9), at(30, 12));
  expect((await tileAt(page, at(30, 10))).road).toBe(1);
  expect((await tileAt(page, at(30, 10))).roadNet).not.toBe(1);
  await page.keyboard.press('2');
  await startDrag(page, at(31, 9), at(32, 10));
  await expect.poll(async () => (await preview(page))?.warnTiles.length).toBe(4);
  expect((await preview(page))!.okTiles).toEqual([]);
  await expect(warnings).toHaveText([
    '4 tiles have a road within 3 tiles that does not reach the highway: they will not develop until it is connected',
  ]);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect((await tileAt(page, at(31, 9))).zone).toBe(0);

  // Next to the highway: all green, only the power line (no plant yet) — a warning, so the tooltip is amber.
  await startDrag(page, at(40, 1), at(41, 2));
  await expect.poll(async () => (await preview(page))?.okTiles.length).toBe(4);
  expect((await preview(page))!.warnTiles).toEqual([]);
  await expect(tooltip).toHaveAttribute('data-tone', 'partial');
  await expect(warnings).toHaveText(['4 tiles have no power yet: nothing is built until a power plant or a power line is within 4 tiles of the zone']);
  const beforeNear = await funds(page);
  await page.mouse.up();
  expect(beforeNear - (await funds(page))).toBe(4 * 10); // four low lots at $10
  expect((await tileAt(page, at(41, 2))).zone).toBe(2);
  expect(errors).toEqual([]);
});

test('not enough money: red tooltip while dragging, nothing applied, the reason lingers', async ({ page }) => {
  const errors = await boot(page);
  // The city spends most of its start money first, like a player: a waste-to-energy plant ($25,000) from
  // the waste palette. High-density zoning of the whole map ($20 a tile) is then more than is left.
  await selectFamilyTool(page, 'waste', 'place-waste_to_energy');
  // Clear of the highway and of the waste map's legend (it covers the map's west corner).
  const plant = (await highwayFrame(page))(40, 3);
  await hoverTile(page, plant);
  await expect.poll(async () => (await preview(page))?.cmd).toMatchObject({ type: 'placeBuilding', kind: 'waste_to_energy', ...plant });
  await expect.poll(async () => (await preview(page))?.severity).not.toBe('error');
  await page.mouse.down();
  await page.mouse.up();
  expect((await tileAt(page, plant)).buildingInfo).toMatchObject({ kind: 'waste_to_energy' });
  const left = await funds(page);
  expect(left).toBe(START_FUNDS - 25_000);

  await page.keyboard.press('3');
  await selectZoneDensity(page, 'high');
  // Corner to corner: every step re-validates thousands of tiles, so few steps (a slow frame each).
  await startDrag(page, { x: 0, y: 0 }, { x: 63, y: 63 }, 3);
  await expect.poll(async () => (await preview(page))?.issue).toBe('insufficient_funds');
  const p = (await preview(page))!;
  expect(p.result.cost).toBeGreaterThan(left);
  expect(p.okTiles).toEqual([]);
  expect(p.badTiles.length).toBeGreaterThan(4000);
  const tooltip = page.getByTestId('tool-tooltip');
  await expect(tooltip).toHaveAttribute('data-tone', 'error');
  await expect(tooltip).toContainText('Not enough money');
  await expect(page.getByTestId('tool-cost')).toHaveText(`$${p.result.cost.toLocaleString('en-US')}`);
  await page.screenshot({ path: 'test-results/shots/tools-no-money.png' });

  // The notice lives NOTICE_MS (1.5 s) of real time: leave the map right after the release and look
  // at once, the state checks come after.
  await page.mouse.up();
  await page.mouse.move(5, 5); // off the map: only the notice keeps the tooltip up
  await expect(page.getByTestId('tool-reason')).toHaveText('Not enough money');
  expect(await funds(page)).toBe(left);
  expect((await tileAt(page, { x: 1, y: 30 })).zone).toBe(0);
  await expect(tooltip).toBeHidden({ timeout: 5000 });
  expect(errors).toEqual([]);
});

test('RMB click and Esc cancel a drag; a second Esc returns to inspect', async ({ page }) => {
  const errors = await boot(page);
  const at = await highwayFrame(page);
  await page.keyboard.press('r');
  await startDrag(page, at(30, 1), at(30, 6));
  await expect.poll(async () => (await preview(page))?.okTiles.length).toBe(6);
  const b = await screenOf(page, at(30, 6));
  await page.mouse.down({ button: 'right' });
  await page.mouse.up({ button: 'right' });
  await expect.poll(async () => (await preview(page))?.phase).toBe('hover');
  await page.mouse.move(b.x + 2, b.y + 1);
  await page.mouse.up();
  expect(await funds(page)).toBe(START_FUNDS);
  expect((await tileAt(page, at(30, 3))).road).toBe(0);

  await startDrag(page, at(30, 1), at(30, 6));
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(await funds(page)).toBe(START_FUNDS);
  expect(await page.evaluate(() => window.__city!.getSnapshot().tool)).toBe('road');
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => window.__city!.getSnapshot().tool)).toBe('inspect');
  expect(await page.evaluate(() => window.__city!.view().grid)).toBe(false);

  // Inspect: a click selects the tile.
  const c = await screenOf(page, { x: 12, y: 13 });
  await page.mouse.click(c.x, c.y);
  expect(await page.evaluate(() => window.__city!.getSnapshot().selectedTile)).toEqual({ x: 12, y: 13 });
  expect(errors).toEqual([]);
});

test('power plant: green footprint and price at the cursor, a click builds it and powers 4 tiles around it (T06, P4-01)', async ({ page }) => {
  const errors = await boot(page);
  const at = await highwayFrame(page);
  await page.keyboard.press('p'); // the coal plant, 4×4 (P3-00)

  // Over the highway: the footprint tiles on it are red.
  const onHighway = at(10, -1);
  const h = await screenOf(page, onHighway);
  await page.mouse.move(h.x, h.y);
  await expect.poll(async () => (await preview(page))?.issue).toBe('occupied');
  expect((await preview(page))!.badTiles).toHaveLength(4);
  await expect(page.getByTestId('tool-tooltip')).toContainText('Something is in the way');

  // Two tiles off the highway: free, within road reach.
  const site = at(10, 2);
  const t = await screenOf(page, site);
  await page.mouse.move(t.x, t.y);
  await expect.poll(async () => (await preview(page))?.severity).toBe('ok');
  const p = (await preview(page))!;
  expect(p.outline).toMatchObject({ x: site.x, y: site.y, w: 4, h: 4 });
  expect(p.okTiles).toHaveLength(16);
  expect(p.badTiles).toEqual([]);
  expect(p.result.cost).toBe(10_000);
  await expect(page.getByTestId('tool-tooltip')).toContainText('$10,000');

  await page.mouse.click(t.x, t.y);
  expect(await funds(page)).toBe(START_FUNDS - 10_000);
  const placed = await tileAt(page, site);
  expect(placed.buildingInfo).toMatchObject({ kind: 'coal_plant', w: 4, h: 4, state: 'active' });
  expect(placed.power).toBe(1);
  expect((await tileAt(page, at(17, 2))).power).toBe(1); // 4 tiles from the plant
  expect((await tileAt(page, at(18, 2))).power).toBe(0); // 5 tiles: out of reach
  expect((await tileAt(page, at(30, 0))).power).toBe(0); // the highway far from the plant: roads carry no power (P4-01)
  expect(await page.evaluate(() => window.__city!.getSnapshot().stats.powerSupply)).toBe(6000); // SC4 MWh a month (P3-10)
  expect(errors).toEqual([]);
});

test('power line (P4-01): a zone 16 tiles from the plant gets power once a line is dragged to it; the preview price is the charge', async ({ page }) => {
  const errors = await boot(page);
  const at = await highwayFrame(page);
  // A coal plant two tiles off the highway (10..13 along) and homes 16 tiles further along it.
  await page.keyboard.press('p');
  const site = at(10, 2);
  const t = await screenOf(page, site);
  await page.mouse.move(t.x, t.y);
  await expect.poll(async () => (await preview(page))?.severity).toBe('ok');
  await page.mouse.click(t.x, t.y);
  await page.keyboard.press('1');
  await dragTiles(page, at(30, 2), at(32, 3));
  const lot = at(31, 2);
  expect((await tileAt(page, lot)).zone).toBe(1);
  expect((await tileAt(page, lot)).power).toBe(0); // its own grid, without a plant

  // The line from next to the plant to 4 tiles before the zone: preview, then the release charges exactly that.
  await selectFamilyTool(page, 'power', 'power-line');
  expect(await page.evaluate(() => window.__city!.getSnapshot().tool)).toBe('power-line');
  const before = await funds(page);
  await startDrag(page, at(14, 3), at(26, 3));
  await expect.poll(async () => (await preview(page))?.severity).toBe('ok');
  const cost = (await preview(page))!.result.cost;
  expect(cost).toBe(13 * 2); // 13 tiles at $2 (BALANCE §4 P)
  // What the line would light (P4-07): the plant by name and the six lots of the zone.
  await expect(page.getByTestId('tool-tooltip')).toContainText('Connects coal power plant to 6 lots');
  await page.mouse.up();
  expect(await funds(page)).toBe(before - cost);
  expect((await tileAt(page, at(20, 3))).powerLine).toBe(1);
  expect((await tileAt(page, lot)).power).toBe(1);
  expect(await page.evaluate(() => window.__city!.getSnapshot().stats.powerGrids.length)).toBe(1);
  expect(errors).toEqual([]);
});


test('water pipe (P4-02): the tool shows Underground over the map on screen and gives it back; the bulldozer there takes pipes', async ({ page }) => {
  const errors = await boot(page);
  const at = await highwayFrame(page);
  // The player's own map first: Fire.
  await page.getByTestId('overlay-fire').click();
  await expect.poll(async () => (await page.evaluate(() => window.__city!.getSnapshot().overlay))).toBe('fire');

  // The pipe tool: Underground over it, the legend of the pipes.
  await selectFamilyTool(page, 'water', 'pipe');
  await expect.poll(async () => (await page.evaluate(() => window.__city!.getSnapshot().overlay))).toBe('underground');
  await expect(page.getByTestId('overlay-legend').locator('[data-key="pipe"]')).toBeVisible();
  const before = await funds(page);
  await startDrag(page, at(8, 2), at(16, 2));
  await expect.poll(async () => (await preview(page))?.severity).not.toBe('idle');
  const cost = (await preview(page))!.result.cost;
  expect(cost).toBe(9 * 11); // 9 tiles at $11 (X37)
  await page.mouse.up();
  expect(before - (await funds(page))).toBe(cost);
  expect((await tileAt(page, at(12, 2))).pipe).toBe(1);

  // Leaving the pipe tool brings the Fire map back (the bulldozer has no map of its own).
  await page.keyboard.press('x');
  await expect.poll(async () => (await page.evaluate(() => window.__city!.getSnapshot().overlay))).toBe('fire');
  // Underground from the maps panel: the bulldozer there takes out pipes, $1 a tile, and nothing above them.
  await page.getByTestId('overlay-underground').click();
  await expect.poll(async () => (await page.evaluate(() => window.__city!.getSnapshot().overlay))).toBe('underground');
  const beforeRemove = await funds(page);
  await dragTiles(page, at(10, 2), at(11, 2));
  expect(beforeRemove - (await funds(page))).toBe(2);
  expect((await tileAt(page, at(10, 2))).pipe).toBe(0);
  expect((await tileAt(page, at(12, 2))).pipe).toBe(1);
  expect(errors).toEqual([]);
});

test('road to the map edge (P5-04): the tooltip promises the office cap, the built road connects and runs on past the edge', async ({ page }) => {
  const errors = await boot(page);
  const at = await highwayFrame(page);
  const n = (await snapshot(page)).mapSize;
  const h = at(0, 0);
  const across = h.x === 0 ? h.y : h.x;
  const toEdge = across < n / 2 ? -across : n - 1 - across;
  await aimAt(page, at(20, Math.round(toEdge / 2)), 44); // tiles across the screen height: the whole road in view
  await waitForCameraIdle(page);
  await page.keyboard.press('r');
  await startDrag(page, at(20, Math.sign(toEdge)), at(20, Math.sign(toEdge) * 2));
  const b = await screenOf(page, at(20, toEdge));
  await page.mouse.move(b.x, b.y, { steps: 10 });
  await expect.poll(async () => (await preview(page))?.okTiles.length).toBe(Math.abs(toEdge));
  await expect(page.getByTestId('tool-tooltip')).toContainText('Connects to SimNation: +10,000 office cap');
  await page.mouse.up();
  expect((await snapshot(page)).demandWhy.connections).toEqual({ highway: 2, road: 1 });
  // The edge piece is straight (N | S or E | W): it leaves the map.
  expect([5, 10]).toContain((await tileAt(page, at(20, toEdge))).roadMask);
  expect(errors).toEqual([]);
});
