import { expect, test, type Page } from '@playwright/test';
import {
  advance,
  aimAt,
  buildingsOfKind,
  clickTile,
  collectConsoleErrors,
  dragTiles,
  funds,
  gotoGame,
  hash,
  highwayFrame,
  hoverTile,
  notificationsOf,
  pickMap,
  preview,
  screenOf,
  selectFamilyTool,
  selectTool,
  setFundingInBudget,
  snapshot,
  startDrag,
  tileInfo,
  view,
  type Tile,
} from './helpers.ts';

// Network diagnosis of proto-4 (P4-07): City issues names the cause in the networks and its fix leads to the right
// tool, map and place. P4-09: the proto-4 city from scratch, and the network incidents of the month close — a pump over
// dirty water, pipe bursts and their repair, a utility strike and sparks. The player acts with the mouse and the HUD;
// the debug API aims, steps and reads.

test.use({ viewport: { width: 1280, height: 800 } });

async function boot(page: Page, fixture: string): Promise<string[]> {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { load: `fixture:${fixture}`, speed: 0, autosave: 0 });
  return errors;
}

test('a district cut off its power line: City issues names the gap, its fix is the line tool there; the line connects the plant again', async ({ page }) => {
  test.slow(); // a town, City issues and two drags on software WebGL
  const errors = await boot(page, 'e2e-town-32');
  // The town's only line runs from its plant across the highway, (21, 23) to (21, 19): bulldoze it.
  const house = (await page.evaluate(() => window.__city!.getSnapshot().stats.population)) > 0;
  expect(house).toBe(true);
  await selectTool(page, 'bulldoze');
  await aimAt(page, { x: 21, y: 21 });
  await dragTiles(page, { x: 21, y: 19 }, { x: 21, y: 23 });
  expect((await tileInfo(page, { x: 21, y: 21 })).powerLine).toBe(0);
  expect((await tileInfo(page, { x: 8, y: 6 })).power).not.toBe(1);

  // City issues: the cause, the line it takes, the place to start it.
  await page.getByTestId('open-issues').click();
  const issue = page.locator('[data-testid="issue"][data-code="no_power_reach"]');
  await expect(issue).toHaveCount(1);
  await expect(issue).toContainText('Districts out of a power grid');
  await expect(issue).toContainText('A power line of');
  const problem = (await snapshot(page)).issues!.find((p) => p.code === 'no_power_reach')!;
  const gap: Tile = { x: problem.exampleTile! % 32, y: Math.floor(problem.exampleTile! / 32) };
  await issue.getByTestId('issue-show').click();
  await expect.poll(async () => (await view(page)).target).toEqual({ x: gap.x + 0.5, y: gap.y + 0.5 });
  await issue.getByTestId('issue-action').click();
  await expect.poll(async () => (await snapshot(page)).tool).toBe('power-line');

  // The line again: the preview names the plant and what it lights; the charge is the preview's price.
  const before = await funds(page);
  await startDrag(page, { x: 21, y: 23 }, { x: 21, y: 19 });
  await expect.poll(async () => (await preview(page))?.severity).toBe('ok');
  const cost = (await preview(page))!.result.cost;
  await expect(page.getByTestId('tool-tooltip')).toContainText('Connects coal power plant to');
  await page.mouse.up();
  expect(before - (await funds(page))).toBe(cost);
  expect((await tileInfo(page, { x: 8, y: 6 })).power).toBe(1);
  await expect.poll(async () => (await snapshot(page)).issues?.some((p) => p.code === 'no_power_reach') ?? false).toBe(false);
  expect(errors).toEqual([]);
});

test('water at 40 %: City issues says the radius shrank and by how much; its fix is a pump with the water map', async ({ page }) => {
  test.slow(); // demo-64 and the budget on software WebGL
  const errors = await boot(page, 'demo-64');
  await setFundingInBudget(page, 'water', 40);
  await page.getByTestId('open-issues').click();
  const issue = page.locator('[data-testid="issue"][data-code="water_radius_shrunk"]');
  await expect(issue).toHaveCount(1);
  await expect(issue).toContainText('Water radius shrunk');
  const problem = (await snapshot(page)).issues!.find((p) => p.code === 'water_radius_shrunk')!;
  await expect(issue).toContainText(`The pumps cover ${problem.detail.share}% of what their network uses`);
  // The inspector of its worst building says the same.
  await issue.getByTestId('issue-show').click();
  await expect(page.getByTestId('info-water-cause')).toContainText('Water radius shrunk');
  // Show keeps City issues open beside the inspector on a wide window; open it again only if it closed.
  if (!(await issue.isVisible())) await page.getByTestId('open-issues').click();
  await issue.getByTestId('issue-action').click();
  await expect.poll(async () => (await snapshot(page)).tool).toBe('place-water_pump');
  expect((await snapshot(page)).overlay).toBe('water');
  expect(errors).toEqual([]);
});

async function inspect(page: Page, t: Tile): Promise<void> {
  await selectTool(page, 'inspect');
  await aimAt(page, t);
  await clickTile(page, t);
  await expect(page.getByTestId('info-coords')).toHaveText(`Tile ${t.x}, ${t.y}`);
}

/** A click on a tile with the current placement tool, once its preview there applies. */
async function placeAt(page: Page, t: Tile): Promise<void> {
  await aimAt(page, t);
  await hoverTile(page, t);
  await expect.poll(async () => (await preview(page))?.severity).toBe('ok');
  const p = await screenOf(page, t);
  await page.mouse.click(p.x, p.y);
}

test('a proto-4 city from scratch: a plant away from homes and its line, a pump and pipes on the Underground view, the maps on a short window, the networks in the budget and the station window, save and load', async ({ page }) => {
  test.slow(); // a new city, two drags, the compact HUD and a save on software WebGL
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { seed: 7, speed: 0, autosave: 0 });
  const at = await highwayFrame(page);

  // A coal plant two tiles off the highway, homes 16 tiles further along it: their own grid, dark.
  await page.keyboard.press('p');
  const plant = at(10, 2);
  await placeAt(page, plant);
  await page.keyboard.press('1');
  await aimAt(page, at(31, 2));
  await dragTiles(page, at(30, 2), at(32, 3));
  const lot = at(31, 2);
  expect((await tileInfo(page, lot)).zone).toBe(1);
  expect((await tileInfo(page, lot)).power).toBe(0);

  // The power line from beside the plant to 4 tiles before the zone: the homes get power through it.
  await selectFamilyTool(page, 'power', 'power-line');
  await aimAt(page, at(20, 3));
  await dragTiles(page, at(14, 3), at(26, 3));
  expect((await tileInfo(page, lot)).power).toBe(1);
  expect((await snapshot(page)).stats.powerGrids).toHaveLength(1);

  // A pump by the homes; the player's map is Fire. The pipe tool shows Underground; pipes water the lots; the road
  // tool gives the Fire map back.
  await selectFamilyTool(page, 'water', 'place-water_pump');
  const pump = at(28, 3);
  await placeAt(page, pump);
  await pickMap(page, 'fire');
  await expect.poll(async () => (await snapshot(page)).overlay).toBe('fire');
  await selectFamilyTool(page, 'water', 'pipe');
  await expect.poll(async () => (await snapshot(page)).overlay).toBe('underground');
  await dragTiles(page, at(28, 4), at(33, 4));
  expect((await tileInfo(page, at(30, 4))).pipe).toBe(1);
  expect((await tileInfo(page, lot)).water).toBe(1);
  await page.keyboard.press('r');
  await expect.poll(async () => (await snapshot(page)).overlay).toBe('fire');

  // A short window: the maps panel is one Maps button; Underground and Water from its popover.
  await page.setViewportSize({ width: 1024, height: 640 });
  await expect(page.getByTestId('overlay-menu')).toBeVisible({ timeout: 30_000 });
  await pickMap(page, 'underground');
  await expect.poll(async () => (await snapshot(page)).overlay).toBe('underground');
  await pickMap(page, 'water');
  await expect.poll(async () => (await snapshot(page)).overlay).toBe('water');
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByTestId('overlay-menu')).toHaveCount(0, { timeout: 30_000 });

  // The budget: Power and Water have sliders; below 50 % the water line warns of bursts.
  await page.getByTestId('open-budget').click();
  await page.getByTestId('budget-tab-funding').click();
  await expect(page.getByTestId('funding-power')).toBeVisible();
  await expect(page.getByTestId('funding-risk-power')).toHaveText('Power lines spark below 50%');
  await page.getByTestId('funding-water').fill('40');
  await expect(page.getByTestId('funding-level-water')).toHaveText('40%');
  await expect(page.getByTestId('funding-risk-water')).toHaveText('Below 50%: pipes burst, the bursts spread and sinkholes wreck buildings');
  await expect(page.getByTestId('funding-risk-water')).toHaveClass(/bad/);
  await page.getByTestId('funding-water').fill('100');
  await expect(page.getByTestId('funding-level-water')).toHaveText('100%');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('budget-panel')).toHaveCount(0);

  // The station window: as new, and how long it lasts at today's load.
  await inspect(page, at(11, 3));
  await expect(page.getByTestId('info-condition')).toContainText(/^100% — about [\d,]+ years left/);
  await expect(page.getByTestId('info-station-network')).toBeVisible();
  await page.keyboard.press('Escape');

  // Save in the middle of the game, play on, load: the same city.
  await advance(page, 45);
  const saved = await hash(page);
  await page.getByTestId('open-save-load').click();
  await page.getByTestId('save-name').fill('p4-networks');
  await page.getByTestId('save-submit').click();
  // A slot left by an interrupted run asks first: the second click overwrites it.
  if ((await page.getByTestId('save-submit').textContent()) === 'Overwrite?') await page.getByTestId('save-submit').click();
  await expect(page.getByTestId('save-status')).toHaveText('Saved as “p4-networks”');
  await page.keyboard.press('Escape');
  await advance(page, 30);
  expect(await hash(page)).not.toBe(saved);
  await page.getByTestId('open-save-load').click();
  await page.getByTestId('save-load-p4-networks').click();
  await expect(page.getByTestId('save-load-dialog')).toHaveCount(0);
  expect(await hash(page)).toBe(saved);
  expect((await tileInfo(page, lot)).power).toBe(1);
  expect((await tileInfo(page, at(30, 4))).pipe).toBe(1);
  // The dev save is this test's own: deleted again.
  await page.getByTestId('open-save-load').click();
  await page.getByTestId('save-delete-p4-networks').click();
  await page.getByTestId('save-delete-confirm-p4-networks').click();
  await expect(page.getByTestId('save-status')).toHaveText('Deleted “p4-networks”');
  expect(errors).toEqual([]);
});

test('a pump over dirty water (e2e-networks): it stops, City issues asks for a treatment plant, one built with the mouse makes it pump', async ({ page }) => {
  test.slow();
  const errors = await boot(page, 'e2e-networks');
  // Four coal plants round the pump at (26, 8) (fixtures/saves/README.md): their water over 512 on it.
  const pump: Tile = { x: 26, y: 8 };
  await inspect(page, pump);
  await expect(page.getByTestId('info-station-polluted')).toContainText('Stopped: water pollution');
  await expect(page.getByTestId('info-station-polluted')).toContainText('pumps stop above 512');
  await page.keyboard.press('Escape');
  const before = (await snapshot(page)).water.supply;

  // City issues: the stopped pump and its fix — the treatment plant tool. (The town's own pump at (2, 11) still waters
  // every home, so nobody is dry for this cause: no `pump_polluted` entry, the stopped facility's instead.)
  await page.getByTestId('open-issues').click();
  const issue = page.locator('[data-testid="issue"][data-code="utility_not_working"][data-reason="polluted"]');
  await expect(issue).toHaveCount(1);
  await expect(issue).toContainText('in polluted water');
  await issue.getByTestId('issue-action').click();
  await expect.poll(async () => (await snapshot(page)).tool).toBe('place-water_treatment');

  // The treatment plant west of the town, by its road: the pump runs again at the next recompute.
  await placeAt(page, { x: 5, y: 17 });
  expect((await tileInfo(page, { x: 5, y: 17 })).buildingInfo).toMatchObject({ kind: 'water_treatment' });
  await advance(page, 30);
  await expect.poll(async () => (await snapshot(page)).water.supply).toBeGreaterThan(before);
  await inspect(page, pump);
  await expect(page.getByTestId('info-station-polluted')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('water at 40 % (demo-64): pipes burst and a sinkhole wrecks houses; at 95 % the next close repairs them', async ({ page }) => {
  test.slow(); // demo-64, the budget and two month closes on software WebGL
  const errors = await boot(page, 'demo-64');
  await setFundingInBudget(page, 'water', 40);
  // The month closes draw the bursts from the city's seed (DECISIONS P4-D18): in the demo city regrown by P5-03 a pipe
  // bursts at the first close (under no house) and two at the second, whose sinkhole wrecks houses.
  await advance(page, 60);
  const bursts = await notificationsOf(page, 'pipe_burst');
  const burst = bursts.find((n) => Number(n.params.wrecked) > 0);
  expect(burst).toMatchObject({ params: { funding: 40 } });
  expect(Number(burst!.params.tiles)).toBeGreaterThan(0);
  expect(Number(burst!.params.wrecked)).toBeGreaterThan(0);
  const tile: Tile = burst!.tile!;
  expect((await tileInfo(page, tile)).pipe).toBe(2);
  // The sinkhole (P4-D02 3в): a house beside the burst is abandoned with its cause.
  const wrecked = await page.evaluate(([x, y]) => {
    const c = window.__city!;
    const out: { state: string; cause: string | null }[] = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const b = c.getTile(x! + dx, y! + dy)?.buildingInfo;
        if (b && b.state === 'abandoned') out.push({ state: b.state, cause: b.abandonCause ?? null });
      }
    }
    return out;
  }, [tile.x, tile.y]);
  expect(wrecked).toContainEqual({ state: 'abandoned', cause: 'sinkhole' });
  await page.getByTestId('open-log').click();
  await expect(page.getByTestId('notification-entry').filter({ hasText: 'burst' }).first()).toBeVisible();
  await page.keyboard.press('Escape');

  // Water back above 90 %: the next close repairs every broken pipe.
  await setFundingInBudget(page, 'water', 95);
  await advance(page, 30);
  expect((await tileInfo(page, tile)).pipe).toBe(1);
  expect(await notificationsOf(page, 'pipes_repaired')).toHaveLength(1);
  expect(errors).toEqual([]);
});

test('power at 40 % (demo-64): the power department strikes at the fourth close for a year; a new line sparks at the seventh', async ({ page }) => {
  test.slow(); // demo-64, the budget and seven month closes on software WebGL
  const errors = await boot(page, 'demo-64');
  // P5-02: the demo city runs on wind with few power lines, so the player draws one over open land (20 tiles at
  // (40..59, 40)) for the sparks to come from.
  await selectFamilyTool(page, 'power', 'power-line');
  await aimAt(page, { x: 50, y: 40 }, 34);
  await dragTiles(page, { x: 40, y: 40 }, { x: 59, y: 40 });
  expect((await tileInfo(page, { x: 52, y: 40 })).powerLine).toBe(1);
  await page.keyboard.press('Escape');
  await setFundingInBudget(page, 'power', 40);
  await advance(page, 90);
  expect((await snapshot(page)).funding.power).toBe(40);
  expect(await notificationsOf(page, 'strike_started')).toEqual([]);
  await advance(page, 30);
  const [strike] = await notificationsOf(page, 'strike_started');
  expect(strike).toMatchObject({ params: { service: 'power', months: 12 } });
  // The budget shows the strike in the power department's row.
  await page.getByTestId('open-budget').click();
  await page.getByTestId('budget-tab-funding').click();
  await expect(page.getByTestId('funding-strike-power')).toBeVisible();
  await page.keyboard.press('Escape');
  await advance(page, 90);
  const [spark] = await notificationsOf(page, 'power_line_spark');
  expect(spark).toMatchObject({ params: { sparks: 1, funding: 40 } });
  expect((await tileInfo(page, spark!.tile!)).powerLine).toBe(1);
  expect(errors).toEqual([]);
});
