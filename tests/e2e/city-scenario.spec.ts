import { expect, test, type Page } from '@playwright/test';
import {
  advance,
  aimAt,
  collectConsoleErrors,
  funds,
  gotoGame,
  hash,
  highwayFrame,
  hoverTile,
  isStaticBuild,
  parseMoney,
  preview,
  selectFamilyTool,
  selectTool,
  selectZoneDensity,
  settleChunks,
  snapshot,
  startDrag,
  tileInfo,
  view,
  waitForGame,
  type Tile,
} from './helpers.ts';

// The main player scenario of proto-2 (P2-14, PLAN §5): a new city through the New City dialog; zones in
// three densities, a park and a plaza, a landfill, the four services; the loan; the forecast's deficit,
// funding cuts and a demolished clinic; the month statement; save, reload and load, and the same city
// afterwards. Like a player: the toolbar, the palettes, the density picker, the budget, services and
// Save / Load windows and the mouse on the map. `window.__city` aims (tile → screen), steps time and
// reads state; it changes nothing. Seed 7 on 64×64: the highway runs down column 29; the game is paused
// while building, so every command applies at once and the town grows the same way on every run. It
// runs on the dev server and on the static build (`preview` project).
//
// Proto-3 (P3-00) starts a city with $100,000 and gives the services SimCity 4 prices: the town no longer
// runs out of money while it builds, so the loan is taken by choice and the forecast's deficit is the
// month's (upkeep above taxes, funds falling), not funds below zero. A building dearer than the funds is
// shown in build-tools.spec.ts on demo-64.

test.use({ viewport: { width: 1280, height: 800 } });

const ZONE_COST = { low: 10, medium: 20, high: 50 } as const; // BALANCE.money.zoneCost, per tile
const DENSITY_CODE = { low: 1, medium: 2, high: 3 } as const;
const ZONE_CODE = { 'zone-r': 1, 'zone-c': 2, 'zone-i': 3 } as const;
const LOAN = 10_000; // the loan tab's first offer (LOAN_OFFER)

function tilesOf(a: Tile, b: Tile): Tile[] {
  const out: Tile[] = [];
  for (let y = Math.min(a.y, b.y); y <= Math.max(a.y, b.y); y++) {
    for (let x = Math.min(a.x, b.x); x <= Math.max(a.x, b.x); x++) out.push({ x, y });
  }
  return out;
}

async function tooltipCost(page: Page): Promise<number> {
  const cost = page.getByTestId('tool-cost');
  await expect(cost).toBeVisible();
  return parseMoney(await cost.textContent());
}

/** Hovers `site` with a building tool, checks the preview, clicks: the charge equals the tooltip's price. */
async function placeAt(page: Page, site: Tile, kind: string): Promise<number> {
  await hoverTile(page, site);
  await expect.poll(async () => (await preview(page))?.cmd).toMatchObject({ type: 'placeBuilding', kind, x: site.x, y: site.y });
  await expect.poll(async () => (await preview(page))?.severity).not.toBe('error');
  const cost = await tooltipCost(page);
  const before = await funds(page);
  await page.mouse.down();
  await page.mouse.up();
  expect(before - (await funds(page)), kind).toBe(cost);
  expect((await tileInfo(page, site)).buildingInfo, kind).toMatchObject({ kind, x: site.x, y: site.y });
  return cost;
}

/** Levels of the zone buildings standing on these tiles. */
async function levelsOn(page: Page, tiles: Tile[]): Promise<number[]> {
  return page.evaluate((list) => {
    const out: number[] = [];
    for (const t of list) {
      const b = window.__city!.getTile(t.x, t.y)!.buildingInfo;
      if (b && ['R', 'C', 'I'].includes(b.kind) && b.x === t.x && b.y === t.y) out.push(b.level);
    }
    return out;
  }, tiles);
}

/** The month statement's "last month" column, row by row, as the player reads it. */
/** The last month's column of the statement; `lines`: the expense lines under the upkeep (P3-13) instead of the totals. */
async function lastMonthColumn(page: Page, lines = false): Promise<number[]> {
  const cells = await page
    .getByTestId('budget-report')
    .locator(lines ? 'tbody tr.line' : 'tbody tr:not(.line)')
    .evaluateAll((rows) => rows.map((r) => r.querySelectorAll('td')[1]?.textContent?.trim() ?? ''));
  return cells.map((c) => parseMoney(c));
}

test('proto-2 city: densities, a park and a plaza, a landfill, services and a loan, funding against the forecast, the statement, save and load', async ({ page }) => {
  // The longest player scenario: ~40 mouse actions and five windows on software WebGL (frames up to ~2 s
  // under a full run). The first-prototype main scenario has 150 s for about half of that.
  test.setTimeout(240_000);
  const errors = collectConsoleErrors(page);

  await test.step('a new city through the New City dialog: name, seed, size; local fires on by default', async () => {
    await gotoGame(page, { seed: 3, size: 32, speed: 0, autosave: 0 });
    await page.getByTestId('open-new-city').click();
    const dialog = page.getByTestId('new-city-dialog');
    await expect(dialog).toBeVisible();
    await page.getByTestId('new-city-name').fill('Proto Town');
    await page.getByTestId('new-city-seed').fill('7');
    await dialog.locator('label', { has: page.getByTestId('new-city-size-64') }).click();
    await expect(page.getByTestId('new-city-fires')).toBeChecked();
    await page.getByTestId('new-city-create').click();
    await expect(dialog).toHaveCount(0);
    expect(await snapshot(page)).toMatchObject({ name: 'Proto Town', seed: 7, mapSize: 64, tick: 0, funds: 100_000, speed: 0 });
    expect((await page.evaluate(() => window.__city!.getSim())).options.localFires).toBe(true);
    await settleChunks(page);
  });

  const at = await highwayFrame(page);
  const zones = {
    rLow: tilesOf(at(11, 1), at(13, 4)),
    rMedium: tilesOf(at(11, 5), at(13, 8)),
    rHigh: tilesOf(at(11, 9), at(13, 12)),
    cHigh: tilesOf(at(15, 1), at(16, 5)),
    iMedium: tilesOf(at(15, 7), at(16, 12)),
  };
  const clinicSite = at(18, 6);

  await test.step('two streets from the highway, each for the price in the tooltip', async () => {
    await selectTool(page, 'road');
    for (const along of [14, 20]) {
      const before = await funds(page);
      await startDrag(page, at(along, 0), at(along, 12));
      await expect.poll(async () => (await preview(page))?.okTiles.length).toBe(12);
      const cost = await tooltipCost(page);
      await page.mouse.up();
      expect(before - (await funds(page))).toBe(cost);
      expect((await tileInfo(page, at(along, 12))).road).toBe(1);
    }
  });

  await test.step('zones in three densities with the picker: low, medium and high homes, high shops, medium industry', async () => {
    const plan = [
      ['zone-r', zones.rLow, 'low'],
      ['zone-r', zones.rMedium, 'medium'],
      ['zone-r', zones.rHigh, 'high'],
      ['zone-c', zones.cHigh, 'high'],
      ['zone-i', zones.iMedium, 'medium'],
    ] as const;
    for (const [tool, tiles, density] of plan) {
      await selectTool(page, tool);
      await selectZoneDensity(page, density);
      const before = await funds(page);
      await startDrag(page, tiles[0]!, tiles.at(-1)!);
      await expect.poll(async () => (await preview(page))?.okTiles.length).toBe(tiles.length);
      const cost = await tooltipCost(page);
      expect(cost).toBe(tiles.length * ZONE_COST[density]);
      await page.mouse.up();
      expect(before - (await funds(page))).toBe(cost);
      for (const t of [tiles[0]!, tiles.at(-1)!]) expect(await tileInfo(page, t)).toMatchObject({ zone: ZONE_CODE[tool], density: DENSITY_CODE[density] });
    }
  });

  await test.step('a coal power plant, a power line to the homes and a water pump; a park and a plaza from the parks palette (K)', async () => {
    await selectTool(page, 'place-coal_plant');
    await placeAt(page, at(24, -4), 'coal_plant'); // 4×4, across the highway
    // Power goes by lines, buildings and zones, not along roads (P4-01): a line from the plant to the zones.
    await selectFamilyTool(page, 'power', 'power-line');
    const before = await funds(page);
    await startDrag(page, at(23, -2), at(17, -2));
    await expect.poll(async () => (await preview(page))?.okTiles.length).toBe(7);
    const cost = await tooltipCost(page);
    await page.mouse.up();
    expect(before - (await funds(page))).toBe(cost);
    expect((await tileInfo(page, at(20, -2))).powerLine).toBe(1);
    await selectTool(page, 'place-water_pump');
    await placeAt(page, at(14, -2), 'water_pump');
    await page.keyboard.press('k');
    expect((await snapshot(page)).tool).toBe('place-park');
    await placeAt(page, at(17, 1), 'park');
    await selectFamilyTool(page, 'parks', 'place-plaza');
    await placeAt(page, at(18, 2), 'plaza');
    const s = await snapshot(page);
    expect(s.power.supply).toBeGreaterThan(0);
    expect(s.water.supply).toBeGreaterThan(0);
  });

  await test.step('a landfill from the waste palette: price, upkeep and room before the release', async () => {
    await selectFamilyTool(page, 'waste', 'landfill');
    // By the highway, far from the homes: a landfill is a NIMBY of homes and shops within 32 tiles (P3-09).
    const camera = await view(page);
    const tiles = tilesOf(at(46, 1), at(48, 2));
    await aimAt(page, tiles[1]!, camera.zoom);
    const before = await funds(page);
    await startDrag(page, tiles[0]!, tiles.at(-1)!);
    await expect.poll(async () => (await preview(page))?.okTiles.length).toBe(tiles.length);
    expect((await preview(page))!.cmd).toMatchObject({ type: 'zoneLandfill' });
    await expect(page.getByTestId('tool-tooltip')).toContainText('Holds 1,800 units'); // 300 a tile (SC4, P3-09)
    const cost = await tooltipCost(page);
    await page.mouse.up();
    expect(before - (await funds(page))).toBe(cost);
    for (const t of tiles) expect((await tileInfo(page, t)).zone).toBe(4);
    await page.evaluate((c) => window.__city!.setCamera(c), { zoom: camera.zoom, x: camera.target.x, y: camera.target.y });
  });

  await test.step('police, fire, school and a clinic from their palettes, each for the price in the tooltip', async () => {
    // Side by side south of the second street: the police station 3×2, the fire station 1×2, the school 2×2.
    for (const [tool, site, kind] of [
      ['place-police_station', at(21, 1), 'police_station'],
      ['place-fire_station', at(21, 4), 'fire_station'],
      ['place-primary_school', at(21, 5), 'primary_school'],
      ['place-clinic', clinicSite, 'clinic'],
    ] as const) {
      await selectTool(page, tool);
      await placeAt(page, site, kind);
    }
    await page.keyboard.press('Escape'); // back to inspect
  });

  await test.step('the loan: shown before it is taken, drawn once and kept apart from taxes; its payments are in the forecast', async () => {
    const before = await snapshot(page);
    await page.getByTestId('open-budget').click();
    await expect(page.getByTestId('budget-panel')).toBeVisible();
    await page.getByTestId('budget-tab-loan').click();
    await expect(page.getByTestId('loan-offer')).toBeVisible();
    await page.getByTestId('take-loan').click();
    await expect(page.getByTestId('loan-active')).toBeVisible();
    await expect(page.getByTestId('take-loan')).toBeEnabled(); // up to 10 loans (P3-03)
    const loaned = await snapshot(page);
    expect(loaned.funds).toBe(before.funds + LOAN);
    await expect(page.getByTestId('hud-funds')).toHaveText(`$${loaned.funds.toLocaleString('en-US')}`);
    const next = loaned.budget!.loan.next;

    await page.getByTestId('budget-tab-overview').click();
    await expect(page.getByTestId('statement-draw')).toContainText('$10,000');
    await expect(page.getByTestId('statement-taxes')).not.toContainText('$10,000');
    await page.getByTestId('budget-tab-forecast').click();
    const rows = page.getByTestId('forecast-table').locator('tbody tr');
    await expect(rows).toHaveCount(12);
    await expect(page.getByTestId('forecast-assumptions').locator('li')).toHaveCount(5);
    expect(loaned.budget!.forecast.months[0]).toMatchObject({ interest: next.interest, principal: next.principal });
    const first = rows.first().locator('td');
    await expect(first.nth(2)).toHaveText(`$${next.interest}`);
    await expect(first.nth(3)).toHaveText(`-$${next.principal}`);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('budget-panel')).toHaveCount(0);
  });

  let fundsAt12 = 0;
  await test.step('three months on: the services work, and the forecast shows the deficit — every month spends more than it earns', async () => {
    await advance(page, 90);
    await page.getByTestId('open-services').click();
    const view = (await snapshot(page)).services!;
    for (const s of view.services) {
      expect(s.facilities, s.service).toBe(1);
      expect(s.statuses.working, s.service).toBe(1);
      await expect(page.getByTestId(`service-${s.service}-capacity`)).toHaveText(new RegExp(`^${s.capacity.toLocaleString('en-US')} `));
    }
    await expect(page.getByTestId('services-parks')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('services-panel')).toHaveCount(0);

    await page.getByTestId('open-budget').click();
    await page.getByTestId('budget-tab-forecast').click();
    const now = await snapshot(page);
    const forecast = now.budget!.forecast;
    // The services' upkeep is more than the young town's taxes: funds fall every month. The $100,000 start
    // keeps them above zero for the year (P3-00), and the verdict says so.
    for (const m of forecast.months) expect(m.operatingExpenses).toBeGreaterThan(m.taxes);
    expect(forecast.firstNegative).toBeNull();
    await expect(page.getByTestId('forecast-verdict')).toContainText('stay above zero');
    fundsAt12 = forecast.months[11]!.closingFunds;
    expect(fundsAt12).toBeLessThan(now.funds);
    expect(fundsAt12).toBeLessThan(forecast.months[0]!.closingFunds);
    await expect(page.getByTestId('forecast-table').locator('tbody tr').nth(11)).toContainText(`$${fundsAt12.toLocaleString('en-US')}`);
  });

  await test.step('funding cuts: police, fire and education at 50% halve their capacity and upkeep, the forecast improves', async () => {
    await page.getByTestId('budget-tab-funding').click();
    for (const department of ['police', 'fire', 'education'] as const) {
      await page.getByTestId(`funding-${department}`).fill('50');
      await expect(page.getByTestId(`funding-level-${department}`)).toHaveText('50%');
      const d = (await snapshot(page)).budget!.departments.find((x) => x.department === department)!;
      expect(d.capacity, department).toBe(d.capacityAtFull! / 2);
      expect(d.upkeep, department).toBeLessThan(d.upkeepAtFull);
      await expect(page.getByTestId(`funding-upkeep-${department}`)).toHaveText(`$${d.upkeep}/mo`);
    }
    const better = (await snapshot(page)).budget!.forecast.months[11]!.closingFunds;
    expect(better).toBeGreaterThan(fundsAt12);
    await page.getByTestId('budget-tab-forecast').click();
    await expect(page.getByTestId('forecast-table').locator('tbody tr').nth(11)).toContainText(`$${Math.abs(better).toLocaleString('en-US')}`);
    fundsAt12 = better;
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('budget-panel')).toHaveCount(0);
  });

  await test.step('the clinic is too dear for the town: the bulldozer takes it for the price in the tooltip, its upkeep goes', async () => {
    await selectTool(page, 'bulldoze');
    await hoverTile(page, clinicSite);
    await expect.poll(async () => (await preview(page))?.result.cost ?? 0).toBeGreaterThan(0);
    const cost = await tooltipCost(page);
    const before = await funds(page);
    await page.mouse.down();
    await page.mouse.up();
    expect(before - (await funds(page))).toBe(cost);
    expect((await tileInfo(page, clinicSite)).buildingInfo).toBeNull();
    const s = await snapshot(page);
    expect(s.budget!.departments.find((d) => d.department === 'health')!.upkeep).toBe(0);
    expect(s.budget!.forecast.months[11]!.closingFunds).toBeGreaterThan(fundsAt12);
    await page.keyboard.press('Escape');
  });

  await test.step('a month closes: the statement adds up — opening funds, taxes, expenses, the loan apart, closing funds', async () => {
    await advance(page, 30);
    const flow = (await snapshot(page)).lastMonth!.cashflow!;
    await page.getByTestId('open-budget').click();
    await expect(page.getByTestId('budget-report')).toBeVisible();
    const [opening, taxes, expenses, operating, draw, capital, principal, change, closing] = await lastMonthColumn(page);
    expect([opening, taxes, -expenses!, draw, -capital!, -principal!, closing]).toEqual([
      flow.openingFunds, flow.taxes, flow.operatingExpenses, flow.loanDraws, flow.capitalOutflows, flow.principalPaid, flow.closingFunds,
    ]);
    expect(operating).toBe(taxes! + expenses!);
    // The expense lines under it (P3-13) add up to it.
    expect((await lastMonthColumn(page, true)).reduce((sum, v) => sum + v, 0)).toBe(expenses);
    expect(opening! + taxes! + expenses! + draw! + capital! + principal!).toBe(closing);
    expect(change).toBe(closing! - opening!);
    expect(capital).toBeLessThan(0); // the clinic's demolition: a one-off, not an operating expense
    expect(principal).toBeLessThan(0); // the loan's principal, apart from the expenses
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('budget-panel')).toHaveCount(0);
  });

  await test.step('a year in: low lots stay at stage 1, medium at 2 at most; the town grows', async () => {
    const now = (await snapshot(page)).tick;
    const s = await advance(page, 360 - now);
    expect(s.tick).toBe(360);
    expect(s.population).toBeGreaterThan(0);
    const low = await levelsOn(page, zones.rLow);
    const medium = await levelsOn(page, [...zones.rMedium, ...zones.iMedium]);
    const all = [...low, ...medium, ...(await levelsOn(page, [...zones.rHigh, ...zones.cHigh]))];
    expect(low.length).toBeGreaterThan(0);
    expect(Math.max(...low)).toBe(1);
    expect(Math.max(...medium)).toBeLessThanOrEqual(2);
    expect(all.some((level) => level >= 2)).toBe(true);
  });

  await test.step('Save, reload, Load: the same city, and the same month after it as without the reload', async () => {
    const slot = `proto-${test.info().workerIndex}-${Date.now().toString(36)}`;
    const saved = await snapshot(page);
    const expected = await hash(page);
    await page.getByTestId('open-save-load').click();
    await expect(page.getByTestId('storage-mode')).toContainText(isStaticBuild() ? 'Browser storage' : 'Files');
    await page.getByTestId('save-name').fill(slot);
    await page.getByTestId('save-submit').click();
    await expect(page.getByTestId('save-status')).toHaveText(`Saved as “${slot}”`);
    await page.keyboard.press('Escape');
    await advance(page, 30);
    const monthLater = await hash(page);

    await page.reload(); // ?seed=3: a fresh city, not the saved one
    await waitForGame(page);
    expect(await hash(page)).not.toBe(expected);
    await page.getByTestId('open-save-load').click();
    await expect(page.getByTestId(`save-row-${slot}`)).toContainText('Proto Town');
    await page.getByTestId(`save-load-${slot}`).click();
    await expect(page.getByTestId('save-load-dialog')).toHaveCount(0);
    expect(await hash(page)).toBe(expected);
    await expect(page.getByTestId('city-name')).toHaveText('Proto Town');
    await expect(page.getByTestId('hud-date')).toHaveText(saved.dateLabel);
    await expect(page.getByTestId('hud-funds')).toHaveText(`${saved.funds < 0 ? '-' : ''}$${Math.abs(saved.funds).toLocaleString('en-US')}`);
    const loaded = await snapshot(page);
    expect(loaded.funding).toEqual(saved.funding);
    expect(loaded.history.at(-1)).toEqual(saved.history.at(-1));
    await advance(page, 30);
    expect(await hash(page)).toBe(monthLater);

    await page.getByTestId('open-save-load').click();
    await page.getByTestId(`save-delete-${slot}`).click();
    await page.getByTestId(`save-delete-confirm-${slot}`).click();
    await expect(page.getByTestId(`save-row-${slot}`)).toHaveCount(0);
    await page.keyboard.press('Escape');
  });

  expect(errors).toEqual([]);
});
