import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  advance,
  buildingsOfKind,
  collectConsoleErrors,
  clickTile as clickAt,
  dragTiles,
  gotoGame,
  highwayFrame,
  mapCoverage,
  NEW_PLAYER,
  selectFamilyTool,
  selectTool,
  settleChunks,
  snapshot,
  tileInfo,
} from './helpers.ts';

// Data overlays and the "why isn't it growing?" inspector (T15). Seed 42 on 64×64: the highway runs
// along row 39. A paused game (speed=0): commands apply at once.

test.use({ viewport: { width: 1280, height: 800 } });

async function boot(page: Page, query = '?seed=42&speed=0'): Promise<string[]> {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, query);
  return errors;
}

/** A small town south of x = 28: a street from the highway, R/C/I zones, a coal plant (4×4) by the industry. */
async function town(page: Page): Promise<void> {
  const ok = await page.evaluate(() => {
    const c = window.__city!;
    const path = Array.from({ length: 9 }, (_, k) => ({ x: 28, y: 30 + k }));
    const results = [
      c.dispatch({ type: 'buildRoad', path }).ok,
      c.dispatch({ type: 'zone', rect: { x: 29, y: 30, w: 3, h: 9 }, zone: 'R' }).ok,
      c.dispatch({ type: 'zone', rect: { x: 25, y: 30, w: 3, h: 4 }, zone: 'C' }).ok,
      c.dispatch({ type: 'zone', rect: { x: 25, y: 34, w: 3, h: 5 }, zone: 'I' }).ok,
      c.dispatch({ type: 'placeBuilding', kind: 'coal_plant', x: 22, y: 35 }).ok, // x 22–25, y 35–38: by the highway
    ];
    for (let y = 30; y < 39; y++) results.push(c.debugSpawn({ kind: 'R', x: 30, y, level: 1 }).ok);
    for (let y = 34; y < 39; y++) results.push(c.debugSpawn({ kind: 'R', x: 29, y, level: 1 }).ok);
    for (let y = 34; y < 39; y++) results.push(c.debugSpawn({ kind: 'I', x: 26, y, level: 2 }).ok);
    results.push(c.debugSpawn({ kind: 'C', x: 27, y: 31, level: 1 }).ok);
    c.step(30); // fields and demand of the first month
    return results;
  });
  expect(ok.every(Boolean)).toBe(true);
}

const view = (page: Page) => page.evaluate(() => window.__city!.view());
const perf = (page: Page) => page.evaluate(() => window.__city!.perf());

async function clickTile(page: Page, x: number, y: number): Promise<void> {
  await clickAt(page, { x, y });
  await expect(page.getByTestId('info-coords')).toHaveText(`Tile ${x}, ${y}`);
}

/** The reasons the inspector lists for a tile, checked against the debug API. */
async function reasons(page: Page, x: number, y: number): Promise<string[]> {
  await clickTile(page, x, y);
  const shown = await page.getByTestId('growth-reason').evaluateAll((els) => els.map((e) => e.getAttribute('data-code') ?? ''));
  const api = await page.evaluate(([tx, ty]) => window.__city!.getBlockers(tx!, ty!).map((b) => b.code), [x, y]);
  expect(shown).toEqual(api);
  return shown;
}

test('overlay buttons and the O key switch modes with a legend, without new meshes, within budget', async ({ page }) => {
  const errors = await boot(page);
  await town(page);
  await settleChunks(page);
  await page.mouse.move(640, 300); // the hover frame is on in both counts (and no tooltips in the screenshots)
  // Growth effects of the spawned buildings (~0.5 s of real time) are gone, their draw call with them.
  await expect.poll(() => page.evaluate(() => window.__cityDev!.renderer!.effects.active)).toBe(0);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const before = await perf(page);
  await expect(page.getByTestId('overlay-legend')).toHaveCount(0);

  await page.keyboard.press('o');
  await expect(page.getByTestId('overlay-access')).toHaveAttribute('aria-pressed', 'true');
  const legend = page.getByTestId('overlay-legend');
  await expect(legend).toHaveAttribute('data-mode', 'access');
  await expect(legend.getByTestId('legend-item')).toHaveCount(3);
  // Colour vision (P2-D59): "no road in reach" is striped on the map and on its swatch, the others plain.
  expect(await legend.getByTestId('legend-item').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-key')}:${e.getAttribute('data-pattern')}`))).toEqual([
    'good:none',
    'partial:none',
    'bad:stripes',
  ]);
  await expect(legend.locator('[data-key="bad"] .swatch')).toHaveCSS('background-image', /repeating-linear-gradient/);
  await expect(legend.locator('[data-key="good"] .swatch')).toHaveCSS('background-image', 'none');
  expect((await view(page)).overlay).toMatchObject({ mode: 'access', meshes: 4 });
  expect((await page.evaluate(() => window.__city!.getSnapshot())).overlay).toBe('access');
  await page.screenshot({ path: 'test-results/shots/overlay-access.png' });
  const meshes = (await perf(page)).meshes;
  await expect.poll(async () => (await perf(page)).drawCalls).toBeGreaterThan(before.drawCalls);
  const shown = await perf(page);
  expect(shown.drawCalls - before.drawCalls).toBeLessThanOrEqual(4); // one per 32×32 block at most
  expect(shown.drawCalls).toBeLessThanOrEqual(150);

  // O walks through the rest — the density map (P2-08), then the city maps of P2-11 — and back to none;
  // switching only recolours (no meshes, < a frame; the P2-11 maps also compute their data once).
  const maps = ['parks', 'police', 'fire', 'education', 'health', 'waste'] as const;
  // P4-02: the Underground view after the water map; P4-04: water pollution after the air's (a data map).
  for (const mode of ['power', 'water', 'underground', 'pollution', 'water_pollution', 'desirability', 'density', ...maps] as const) {
    await page.keyboard.press('o');
    await expect(legend).toHaveAttribute('data-mode', mode);
    await expect(page.getByTestId(`overlay-${mode}`)).toHaveAttribute('aria-pressed', 'true');
    const v = await view(page);
    expect(v.overlay.mode).toBe(mode);
    expect(v.overlay.lastMs).toBeLessThan((maps as readonly string[]).includes(mode) || mode === 'water_pollution' ? 40 : 16);
    expect((await perf(page)).meshes).toBe(meshes);
    if (mode === 'desirability') await expect(legend.getByTestId('legend-scale')).toBeVisible();
    // No clinic in the town: every home is out of reach — striped, as its swatch; ramps draw no stripes.
    if (mode === 'health') {
      expect(v.overlay.patterned).toBeGreaterThan(0);
      await expect(legend.locator('[data-key="out_of_range"]')).toHaveAttribute('data-pattern', 'stripes');
      await expect(legend.locator('[data-key="served"]')).toHaveAttribute('data-pattern', 'none');
    }
    // Police and fire coverage is the strength of their field (P3-05, P3-06): a scale, and without a station nothing drawn.
    if (mode === 'police' || mode === 'fire') {
      await expect(legend.locator(`[data-testid="legend-scale"][data-key="${mode === 'fire' ? 'fireStrength' : 'police'}"]`)).toBeVisible();
      expect(v.overlay.patterned).toBe(0);
    }
    if (mode === 'pollution' || mode === 'desirability') expect(v.overlay.patterned).toBe(0);
    // Water pollution (P4-04): a signed scale, cleaned to polluted, and the water buildings.
    if (mode === 'water_pollution') {
      await expect(legend.locator('[data-testid="legend-scale"][data-key="waterPollution"]')).toContainText('-300');
      await expect(legend.locator('[data-key="facility_down"]')).toBeVisible();
    }
    // Underground: the pipes, their broken ones and what they water.
    if (mode === 'underground') await expect(legend.locator('[data-key="pipe"]')).toBeVisible();
    // Density: low, medium, high and landfill.
    if (mode === 'density') await expect(legend.getByTestId('legend-item')).toHaveCount(4);
    await page.screenshot({ path: `test-results/shots/overlay-${mode}.png` });
  }
  await page.keyboard.press('o');
  await expect(legend).toHaveCount(0);
  expect((await view(page)).overlay.mode).toBe('none');
  await expect.poll(async () => (await perf(page)).drawCalls).toBe(before.drawCalls);

  // A click on the active button hides the overlay, so does the legend's close button.
  await page.getByTestId('overlay-water').click();
  await page.getByTestId('overlay-water').click();
  expect((await view(page)).overlay.mode).toBe('none');
  await page.getByTestId('overlay-pollution').click();
  await legend.getByRole('button', { name: 'Hide the overlay' }).click();
  await expect(legend).toHaveCount(0);
  expect((await perf(page)).meshes).toBe(meshes);
  expect(errors).toEqual([]);
});

test('the overlay follows the world: a new road recolours only the blocks in its reach', async ({ page }) => {
  const errors = await boot(page);
  await town(page);
  await page.evaluate(() => window.__city!.setOverlay('access'));
  const start = (await view(page)).overlay.recolored;
  await page.evaluate(() => window.__city!.dispatch({ type: 'buildRoad', path: [{ x: 5, y: 5 }, { x: 6, y: 5 }] }));
  await expect.poll(async () => (await view(page)).overlay.recolored).toBeGreaterThan(start);
  expect((await view(page)).overlay.recolored - start).toBe(1);
  expect(errors).toEqual([]);
});

test('the inspector says why a tile does not grow: no road, cut-off road, no power, pollution, no demand', async ({ page }) => {
  const errors = await boot(page);
  // No demand: months of 20% housing tax push R demand below the point where even speculative
  // building stops (D-43); a zoned lot by a road waits — and without a power plant nothing is built at all
  // (P3-08). Back to 9% before the town is built: demand remembers 20% for 90 days (P3-03), so six months
  // pass before demand for homes is back.
  await page.evaluate(() => {
    const c = window.__city!;
    c.dispatch({ type: 'setTaxRate', zone: 'R', rate: 20 });
    c.step(8 * 30);
    c.dispatch({ type: 'buildRoad', path: Array.from({ length: 4 }, (_, k) => ({ x: 34, y: 35 + k })) });
    c.dispatch({ type: 'zone', rect: { x: 35, y: 35, w: 1, h: 1 }, zone: 'R' });
  });
  expect(await reasons(page, 35, 35)).toEqual(['no_power', 'zone_demand_negative']);
  await expect(page.getByTestId('growth-blockers')).toContainText('No demand for homes');
  await expect(page.getByTestId('growth-blockers')).toContainText('No power: no working power plant in the city: build one');
  await page.evaluate(() => {
    const c = window.__city!;
    c.dispatch({ type: 'setTaxRate', zone: 'R', rate: 9 });
    c.step(6 * 30);
  });
  expect((await snapshot(page)).demand.R).toBeGreaterThan(0);

  await town(page);
  const info = page.getByTestId('growth-blockers');
  // 1. No road within reach (off the network: no power either).
  await page.evaluate(() => window.__city!.dispatch({ type: 'zone', rect: { x: 31, y: 20, w: 2, h: 2 }, zone: 'R' }));
  expect(await reasons(page, 32, 21)).toEqual(['no_road_access', 'no_power']);
  await expect(info).toContainText('No road to the highway within 3 tiles');
  // 2. A road that does not reach the highway.
  await page.evaluate(() => {
    const c = window.__city!;
    c.dispatch({ type: 'buildRoad', path: Array.from({ length: 5 }, (_, k) => ({ x: 36 + k, y: 24 })) });
    c.dispatch({ type: 'zone', rect: { x: 37, y: 25, w: 3, h: 2 }, zone: 'R' });
  });
  expect(await reasons(page, 38, 26)).toEqual(['road_not_connected', 'no_power']);
  await expect(info).toContainText('not connected to the highway');
  // 3. Pollution: the coal plant four tiles away keeps the homes below the stage-2 threshold (SC4 air, P3-08).
  const house = await reasons(page, 29, 36);
  expect(house).toContain('low_desirability');
  await expect(page.getByTestId('growth-drags')).toContainText('air pollution');
  await page.getByTestId('info-panel').screenshot({ path: 'test-results/shots/inspector-pollution.png' });
  // 4. A lot that can develop, by the highway far from the plant: no reasons, "growing normally". Power goes by a
  // line from the town (P4-01), not along the highway.
  await page.evaluate(() => {
    const c = window.__city!;
    c.dispatch({ type: 'buildPowerLine', path: Array.from({ length: 15 }, (_, k) => ({ x: 32 + k, y: 37 })) });
    c.dispatch({ type: 'zone', rect: { x: 50, y: 37, w: 3, h: 1 }, zone: 'R' });
  });
  expect(await reasons(page, 51, 37)).toEqual([]);
  await expect(page.getByTestId('growth-ok')).toHaveText('Growing normally');
  // 5. No power: a young shop next to the street, no plant on its roads after the plant goes.
  await page.evaluate(() => window.__city!.dispatch({ type: 'bulldoze', rect: { x: 22, y: 35, w: 1, h: 1 } }));
  const shop = await reasons(page, 27, 31);
  expect(shop).toContain('no_power');
  await expect(info.getByTestId('growth-checklist')).toContainText('Stage 2 needs all of these');
  await expect(info).toContainText('No power: no working power plant in the city: build one');
  // 6. Not zoned, and a road.
  expect(await reasons(page, 45, 20)).toEqual(['no_zone']);
  expect(await reasons(page, 28, 33)).toEqual(['on_road']);
  expect(errors).toEqual([]);
});

test('a low-density house without water: the checklist names water and density, City issues asks for a water pump first (P2-D51)', async ({ page }) => {
  // The UX review: a new town of low-density homes and industry. The inspector named only the density and
  // City issues said "Raise the density"; medium density bought that way grew nothing, as stage 2 needs a
  // resource as well — since P3-08 water (power is needed from stage 1: a plant comes first, far from the
  // homes). Everything by mouse and HUD buttons; the debug API aims, steps time and reads.
  const errors = await boot(page, '?seed=7&speed=0&autosave=0');
  const at = await highwayFrame(page);
  await selectTool(page, 'road');
  await dragTiles(page, at(30, 1), at(30, 10));
  await selectTool(page, 'zone-r'); // low density: the picker's default
  await expect(page.getByTestId('zone-density-low')).toHaveAttribute('aria-pressed', 'true');
  await dragTiles(page, at(31, 1), at(33, 10));
  await selectTool(page, 'zone-i');
  await dragTiles(page, at(27, 1), at(29, 6));
  // A pipe under the street (P4-02: water goes only through pipes); no pump on it yet.
  await selectFamilyTool(page, 'water', 'pipe');
  await dragTiles(page, at(30, 1), at(30, 11));
  expect((await tileInfo(page, at(30, 5))).pipe).toBe(1);
  // A coal plant by the highway, far beyond its 16 tiles of smoke from the homes.
  await selectTool(page, 'place-coal_plant');
  await clickAt(page, at(50, -4));
  expect((await tileInfo(page, at(50, -4))).buildingInfo).toMatchObject({ kind: 'coal_plant', state: 'active' });
  // A power line from the plant to the homes (P4-01: power goes by lines, buildings and zones, not along roads).
  await selectFamilyTool(page, 'power', 'power-line');
  await dragTiles(page, at(49, -2), at(37, -2));
  expect((await tileInfo(page, at(40, -2))).powerLine).toBe(1);
  await page.keyboard.press('Escape');
  await advance(page, 8 * 30);

  const houses = await buildingsOfKind(page, 'R');
  let house: { x: number; y: number } | null = null;
  for (const h of houses) if ((await tileInfo(page, h)).buildingInfo?.state === 'active') house = house ?? h;
  expect(house, 'an active house').not.toBeNull();
  await clickTile(page, house!.x, house!.y);
  const list = page.getByTestId('growth-checklist');
  await expect(list).toHaveAttribute('data-step', '2');
  await expect(list).toContainText('Stage 2 needs all of these');
  await expect(page.getByTestId('growth-ok')).toHaveCount(0);
  // Every condition of stage 2 is listed, met or not; water and density are both unmet, water first.
  const lines = await list.locator('li').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-check')}:${e.getAttribute('data-code') ?? 'ok'}`));
  expect(lines.map((l) => l.split(':')[0])).toEqual(['road', 'power', 'water', 'density', 'demand', 'desirability', 'age']);
  expect(lines.slice(0, 4)).toEqual(['road:ok', 'power:ok', 'water:no_water', 'density:density_limit']);
  const checks = (await snapshot(page)).selected!.growth!.checks;
  expect(lines).toEqual(checks.map((c) => `${c.code}:${c.blocker?.code ?? 'ok'}`));
  await expect(list.locator('[data-check="water"]')).toContainText('No water: its pipes have no working water pump or tower');
  await expect(list.locator('[data-check="density"]')).toContainText('Low density: stage 2 needs medium or high density');
  await expect(page.getByTestId('growth-missing')).toHaveText(`${checks.filter((c) => c.blocker).length} missing`);
  await page.getByTestId('info-panel').screenshot({ path: 'test-results/shots/inspector-checklist.png' });
  await page.keyboard.press('Escape');

  // City issues: water first — no "Raise the density" for houses that would not grow with it anyway.
  await page.getByTestId('open-issues').click();
  const panel = page.getByTestId('city-issues');
  await expect(panel).toBeVisible();
  await expect(panel.locator('[data-testid="issue"][data-code="density_limit"]')).toHaveCount(0);
  await expect(panel.locator('[data-testid="issue"][data-code="power_shortage"]')).toHaveCount(0);
  const water = panel.locator('[data-testid="issue"][data-code="water_shortage"]');
  await expect(water).toContainText('Growth waits for water');
  await expect(water).toContainText('need water to grow, then denser zoning');
  await expect(water.getByTestId('issue-action')).toHaveText(['Build a water pump']);
  await water.getByTestId('issue-action').click();
  await expect(panel).toHaveCount(0);
  expect(await snapshot(page)).toMatchObject({ tool: 'place-water_pump', overlay: 'water' });

  // A pump at the end of the pipe (P4-02: beside it by side, in the homes' power grid): water is there, and now the
  // density is what the summary and the inspector name. The fix bar says so at once; leaving the tool brings the
  // list back by itself (UX review Low 1).
  const site = at(30, 12);
  await clickAt(page, site);
  expect((await tileInfo(page, site)).buildingInfo).toMatchObject({ kind: 'water_pump', state: 'active' });
  await expect(page.getByTestId('issue-fix')).toHaveAttribute('data-state', 'resolved');
  await page.keyboard.press('Escape');
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('issue-resolved')).toContainText('Growth waits for water');
  await expect(panel.locator('[data-testid="issue"][data-code="water_shortage"]')).toHaveCount(0);
  const density = panel.locator('[data-testid="issue"][data-code="density_limit"]');
  await expect(density).toContainText('Density holds growth back');
  await expect(density.getByTestId('issue-action')).toHaveText(['Raise the density']);
  await page.getByRole('button', { name: 'Close city issues' }).click();
  await clickTile(page, house!.x, house!.y);
  await expect(list.locator('[data-check="water"]')).toHaveAttribute('data-testid', 'growth-met');
  await expect(list.locator('[data-check="density"]')).toHaveAttribute('data-code', 'density_limit');
  expect(errors).toEqual([]);
});

async function box(locator: Locator) {
  const b = await locator.boundingBox();
  if (!b) throw new Error('not visible');
  return b;
}

const overlap = (a: { x: number; y: number; width: number; height: number }, b: typeof a): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test.describe('layout', () => {
  // A new player's browser: the town has no pump yet, so the first steps checklist (P2-D49) is on screen.
  test.use({ storageState: NEW_PLAYER });

  test('layout at 1366×768: overlay toggle and legend keep off the other panels and the map centre', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    const errors = await boot(page);
    await town(page);
    await page.getByTestId('overlay-desirability').click();
    await clickTile(page, 29, 36);
    const panels = [
      await box(page.getByTestId('overlay-legend')),
      await box(page.getByTestId('overlay-toggle')),
      await box(page.getByTestId('demand-bars')),
      await box(page.getByTestId('toolbar')),
      await box(page.getByTestId('info-panel')),
      await box(page.locator('.top .hud-panel').nth(0)),
      await box(page.locator('.top .hud-panel').nth(1)),
      await box(page.getByTestId('first-steps')),
    ];
    for (let i = 0; i < panels.length; i++) {
      for (let j = i + 1; j < panels.length; j++) expect(overlap(panels[i]!, panels[j]!), `panels ${i} and ${j}`).toBe(false);
    }
    const centre = { x: 1366 * 0.3, y: 768 * 0.3, width: 1366 * 0.4, height: 768 * 0.4 };
    for (const p of [...panels.slice(0, 2), panels.at(-1)!]) expect(overlap(p, centre)).toBe(false);
    // With a map, its legend, the inspector and the checklist on screen, most of the window is still the map.
    const c = await mapCoverage(page);
    expect(c.centre).toBe(true);
    expect(c.free).toBeGreaterThanOrEqual(0.62);
    await page.screenshot({ path: 'test-results/shots/overlay-layout-1366.png' });
    expect(errors).toEqual([]);
  });
});
