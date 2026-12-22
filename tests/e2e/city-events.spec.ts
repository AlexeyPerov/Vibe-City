import { expect, test, type Page } from '@playwright/test';
import {
  advance,
  aimAt,
  buildingsOfKind,
  clickTile,
  collectConsoleErrors,
  funds,
  gotoGame,
  hoverTile,
  notificationsOf,
  parseMoney,
  pickMap,
  preview,
  selectFamilyTool,
  selectTool,
  setFundingInBudget,
  snapshot,
  tileInfo,
  view,
  type Placed,
  type Tile,
} from './helpers.ts';

// The small scenarios of proto-3 (P3-17, PLAN K04, K07, K09, K13, K14, K17): a rolling blackout that darkens
// another part of the town each month, a fire hotspot on the Hazard map and in the inspector, a police
// strike at 0 % funding and its end, ordinances that change their own quantity, a waste-to-energy plant
// that makes power. Each on a committed fixture, like a player: the building window, the budget, the
// palettes, the maps and the mouse on the map. `window.__city` aims, steps time and reads state. The old
// save formats are refused in saves.spec.ts and persistence-preview.spec.ts (K15).

test.use({ viewport: { width: 1280, height: 800 } });

async function boot(page: Page, fixture: string): Promise<string[]> {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { load: `fixture:${fixture}`, speed: 0, autosave: 0 });
  return errors;
}

async function inspect(page: Page, t: Tile): Promise<void> {
  await selectTool(page, 'inspect');
  await aimAt(page, t);
  await clickTile(page, t);
  await expect(page.getByTestId('info-coords')).toHaveText(`Tile ${t.x}, ${t.y}`);
}

async function closeInspector(page: Page): Promise<void> {
  await page.getByTestId('info-panel').getByRole('button', { name: 'Close' }).click();
  await expect(page.getByTestId('info-panel')).toHaveCount(0);
}

/** Ids of the zone buildings standing in the dark (their tile shows no power: P4-01 `PowerCode` 2 in a blackout). */
async function darkBuildings(page: Page): Promise<{ dark: number[]; lit: number }> {
  return page.evaluate(() => {
    const c = window.__city!;
    const n = c.getSnapshot().mapSize;
    const dark: number[] = [];
    let lit = 0;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const t = c.getTile(x, y)!;
        const b = t.buildingInfo;
        if (!b || b.x !== x || b.y !== y || b.state !== 'active' || !['R', 'C', 'I'].includes(b.kind)) continue;
        if (t.power !== 1) dark.push(b.id);
        else lit++;
      }
    }
    return { dark, lit };
  });
}

test('a rolling blackout (e2e-start): the wind turbine cut to 30% in its window; each month another part of the town goes dark', async ({ page }) => {
  const errors = await boot(page, 'e2e-start');
  // The starter town's one wind turbine, funded by its planner to need (50 %: 100 of its 200 MWh; P4-08, P5-02).
  const [turbine] = await buildingsOfKind(page, 'wind_turbine');
  await inspect(page, turbine!);
  await expect(page.getByTestId('info-output')).toContainText('100 MWh/month (200 at 100%)');
  await page.getByTestId('building-funding-staff').fill('30');
  await expect(page.getByTestId('building-funding-staff-level')).toHaveText('30%');
  await expect(page.getByTestId('info-output')).toContainText('60 MWh/month (200 at 100%)');
  await closeInspector(page);
  const short = await snapshot(page);
  expect(short.power.supply).toBe(60);
  expect(short.power.demand).toBeGreaterThan(short.power.supply);

  // The month close cuts the shortfall by a rolling blackout (P3-10, AP-24): part of the town, not all of it.
  await advance(page, 30);
  const [notice] = await notificationsOf(page, 'rolling_blackout');
  expect(notice).toBeDefined();
  expect(Number(notice!.params.buildings)).toBeGreaterThan(0);
  const first = await darkBuildings(page);
  expect(first.dark.length).toBeGreaterThan(0);
  expect(first.lit).toBeGreaterThan(0);
  await page.getByTestId('open-log').click();
  await expect(page.getByTestId('notification-entry').filter({ hasText: 'Rolling blackout' })).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('notification-log')).toHaveCount(0);

  // The next month the dark window has moved round the ring: other buildings go dark.
  await advance(page, 30);
  const second = await darkBuildings(page);
  expect(second.dark.length).toBeGreaterThan(0);
  expect(second.lit).toBeGreaterThan(0);
  expect(second.dark).not.toEqual(first.dark);
  expect(second.dark.some((id) => !first.dark.includes(id))).toBe(true);
  expect(errors).toEqual([]);
});

test('a fire hotspot (e2e-fire): the Hazard view of the fire map, the factory in it says its chance and that no station reaches it', async ({ page }) => {
  const errors = await boot(page, 'e2e-fire');
  // The fixture's factories make one hotspot of 61 tiles centred on (3, 24) (`fireHazard`, P3-06; the
  // fixture and its hash are pinned by tools/fixtures.test.ts; P5-03).
  const centre: Tile = { x: 3, y: 24 };
  await pickMap(page, 'fire');
  const legend = page.getByTestId('overlay-legend');
  await expect(legend).toHaveAttribute('data-mode', 'fire');
  await page.getByTestId('legend-view-hazard').click();
  await expect(legend).toHaveAttribute('data-view', 'hazard');
  await expect.poll(async () => (await view(page)).overlay.view).toBe('hazard');
  await expect(legend).toContainText('Flammability');

  const factories = (await buildingsOfKind(page, 'I')).sort((a, b) => dist(a, centre) - dist(b, centre));
  const factory: Placed = factories[0]!;
  await inspect(page, factory);
  await expect(page.getByTestId('info-hotspot')).toContainText('In a fire hotspot: 61 tiles');
  await expect(page.getByTestId('info-hotspot-cover')).toContainText('No fire station reaches it');
  await closeInspector(page);
  expect(errors).toEqual([]);
});

/** Opens the inspector's Indicators section (folded on an 800 px window) and the crime breakdown in it. */
async function openCrimeBreakdown(page: Page): Promise<void> {
  const section = page.getByTestId('info-section-indicators');
  if ((await section.getAttribute('data-open')) !== 'true') await page.getByTestId('info-section-toggle-indicators').click();
  await expect(section).toHaveAttribute('data-open', 'true');
  const toggle = page.getByTestId('crime-breakdown-toggle');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
}

function dist(a: Tile, b: Tile): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

test('a police strike (demo-64): police at 0% strike at a month close, work at 20%, and are back at work once funded again', async ({ page }) => {
  test.slow(); // three month closes of the demo city and two budget visits on software WebGL
  const errors = await boot(page, 'demo-64');
  await setFundingInBudget(page, 'police', 0);
  // The strike stream is drawn from the seed and the month (P3-02): demo-64's police strike at the second close.
  await advance(page, 30);
  expect(await notificationsOf(page, 'strike_started')).toHaveLength(0);
  await advance(page, 30);
  const started = await notificationsOf(page, 'strike_started');
  expect(started).toHaveLength(1);
  expect(started[0]!.params).toMatchObject({ service: 'police', months: 18 });

  await page.getByTestId('open-budget').click();
  await page.getByTestId('budget-tab-funding').click();
  await expect(page.getByTestId('funding-strike-police')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('budget-panel')).toHaveCount(0);
  const [station] = await buildingsOfKind(page, 'police_headquarters'); // P5-03's demo city: a headquarters, no station
  await inspect(page, station!);
  await expect(page.getByTestId('building-strike')).toContainText('on strike');
  await closeInspector(page);

  // Funded again: the next close ends it (mean funding back to 90 %, P3-02).
  await setFundingInBudget(page, 'police', 100);
  await advance(page, 30);
  const ended = await notificationsOf(page, 'strike_ended');
  expect(ended).toHaveLength(1);
  expect(ended[0]!.params).toMatchObject({ service: 'police', reason: 'recovered' });
  await page.getByTestId('open-budget').click();
  await page.getByTestId('budget-tab-funding').click();
  await expect(page.getByTestId('funding-strike-police')).toHaveCount(0);
  await page.keyboard.press('Escape');
  expect(errors).toEqual([]);
});

test('ordinances change their own quantity (demo-64): Power Conservation cuts the demand by 10%, Legalized Gambling raises crime by its factor', async ({ page }) => {
  const errors = await boot(page, 'demo-64');
  // A house whose crime breakdown has the ordinances' factor: the demo city's crime ordinances in force (P5-03's city enacts
  // a different set than P4-01's: the factor is below 1, not a fixed one).
  const [house] = (await buildingsOfKind(page, 'R')).filter((_, i) => i % 7 === 3);
  await inspect(page, house!);
  await openCrimeBreakdown(page);
  const term = page.getByTestId('crime-breakdown-term').and(page.locator('[data-term="ordinance"]'));
  await expect(term).toContainText('×0.');
  const factorOf = async (): Promise<number> => Number(/×([\d.]+)/.exec((await term.textContent()) ?? '')?.[1] ?? NaN);
  const factorBefore = await factorOf();
  const crimeBefore = Number(await page.getByTestId('crime-breakdown-total').textContent());
  await closeInspector(page);

  const before = await snapshot(page);
  await page.getByTestId('open-budget').click();
  await page.getByTestId('budget-tab-ordinances').click();
  for (const id of ['power_saving', 'gambling']) {
    await expect(page.getByTestId(`ordinance-${id}`)).toHaveAttribute('data-state', 'available');
    await page.getByTestId(`ordinance-toggle-${id}`).click();
    await expect(page.getByTestId(`ordinance-${id}`)).toHaveAttribute('data-state', 'in_force');
  }
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('budget-panel')).toHaveCount(0);
  // Power ×0.90 (SC4 Power Conservation Act, research 02 E): the networks see it at once.
  const after = await snapshot(page);
  expect(after.power.demand).toBeCloseTo(before.power.demand * 0.9, 0);
  // Crime ×1.20 (Legalized Gambling) on top of the crime ordinances in force: the house's crime factor rises by it.
  await inspect(page, house!);
  await openCrimeBreakdown(page);
  await expect(term).toContainText('×1.');
  expect(await factorOf()).toBeCloseTo(factorBefore * 1.2, 1);
  expect(Number(await page.getByTestId('crime-breakdown-total').textContent())).toBeGreaterThan(crimeBefore);
  await closeInspector(page);
  expect(errors).toEqual([]);
});

test('a waste-to-energy plant (e2e-start): its SC4 price, then power from the waste it burns, a month after it opens', async ({ page }) => {
  test.slow(); // three month closes and the plant's 4×4 smoke on software WebGL
  const errors = await boot(page, 'e2e-start');
  const site: Tile = { x: 28, y: 0 }; // a free 4×4 corner on the starter town's road
  await selectFamilyTool(page, 'waste', 'place-waste_to_energy');
  await aimAt(page, { x: site.x + 1, y: site.y + 1 });
  await hoverTile(page, site);
  await expect.poll(async () => (await preview(page))?.cmd).toMatchObject({ type: 'placeBuilding', kind: 'waste_to_energy', x: site.x, y: site.y });
  await expect.poll(async () => (await preview(page))?.severity).not.toBe('error');
  const cost = parseMoney(await page.getByTestId('tool-cost').textContent());
  expect(cost).toBe(25_000); // SC4 Waste to Energy Plant (BALANCE.catalog.waste, research 04)
  const before = await funds(page);
  await page.mouse.down();
  await page.mouse.up();
  expect(before - (await funds(page))).toBe(cost);
  await page.keyboard.press('Escape');
  const supply = (await snapshot(page)).power.supply;

  // Built in a month; the next month it burns the town's waste and gives power for it (P3-09, AP-16).
  await advance(page, 30);
  expect((await tileInfo(page, site)).buildingInfo).toMatchObject({ kind: 'waste_to_energy', state: 'construction' });
  await advance(page, 30);
  const plant = (await tileInfo(page, site)).buildingInfo!;
  expect(plant.state).toBe('active');
  expect(plant.output).toBeGreaterThan(0);
  expect((await snapshot(page)).power.supply).toBe(supply + plant.output);
  await inspect(page, site);
  await expect(page.getByTestId('info-facility-power')).toContainText(`${plant.output} of 5,000 MWh this month, from the waste it burnt last month`);
  await closeInspector(page);
  expect(errors).toEqual([]);
});
