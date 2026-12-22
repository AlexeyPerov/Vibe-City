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
  preview,
  selectTool,
  selectZoneDensity,
  setFundingInBudget,
  snapshot,
  tileInfo,
  view,
  type Placed,
  type Tile,
} from './helpers.ts';

// Targeted player scenarios of proto-2 (P2-14): a resource outage and its recovery, a service overload,
// street waste piling up and collected again, a landfill that refuses the dezone tool until it has
// decomposed, a lowered density under an occupied 2×2 and a local fire. The player acts through the
// HUD and the mouse (tools, the budget and services windows, the city summary, the log); the debug API
// only aims (tiles of buildings, the camera), steps time and reads state. Paused games: a command
// applies at once, `step` closes months. The fixtures are deterministic, so is every number here.

test.use({ viewport: { width: 1280, height: 800 } });

const CIVIC = ['police_station', 'fire_station', 'primary_school', 'clinic'] as const; // the kinds demo-64 has (P3-00)
const count = (n: number): string => n.toLocaleString('en-US');
/** Places of a clinic at 100 % (SC4 Medical Clinic, BALANCE §23). */
const CLINIC_PLACES = 500;

async function boot(page: Page, fixture: string): Promise<string[]> {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { load: `fixture:${fixture}`, speed: 0, autosave: 0 });
  return errors;
}

/** The price next to the cursor (what the player sees before the click). */
async function tooltipCost(page: Page): Promise<number> {
  const cost = page.getByTestId('tool-cost');
  await expect(cost).toBeVisible();
  return parseMoney(await cost.textContent());
}

/** A click with the active tool on the tile under the mouse; returns what it charged. */
async function applyAt(page: Page, t: Tile): Promise<number> {
  await hoverTile(page, t);
  await expect.poll(async () => (await preview(page))?.cmd ?? null).not.toBeNull();
  const before = await funds(page);
  await page.mouse.down();
  await page.mouse.up();
  return before - (await funds(page));
}

/** Opens the inspector on a tile (the inspect tool, the camera on it). */
async function inspect(page: Page, t: Tile): Promise<void> {
  await selectTool(page, 'inspect');
  await aimAt(page, t);
  await clickTile(page, t);
  await expect(page.getByTestId('info-coords')).toHaveText(`Tile ${t.x}, ${t.y}`);
}

async function closeServices(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('services-panel')).toHaveCount(0);
}

test('resource outage: bulldozed water buildings leave homes, schools and clinics dry; they keep working and say so; new ones bring the water back', async ({ page }) => {
  // demo-64 on software WebGL: past the default minute under a full run beside P4-09's demo-64 network scenarios.
  test.slow();
  const errors = await boot(page, 'demo-64');
  // demo-64 (P3-15) draws from water towers and a pump: the bulldozer takes them in turn, each comes back as it was.
  const pumps: (Placed & { kind: 'water_pump' | 'water_tower' })[] = [];
  for (const kind of ['water_tower', 'water_pump'] as const) for (const b of await buildingsOfKind(page, kind)) pumps.push({ ...b, kind });
  expect(pumps.length).toBeGreaterThan(1);
  // Police, fire, schools and clinics work without water (P3-05–P3-07): a dry network leaves them working,
  // with the shortage on their status.
  const civic = (await Promise.all(CIVIC.filter((k) => k === 'primary_school' || k === 'clinic').map((k) => buildingsOfKind(page, k)))).flat();
  /** Schools and clinics without water on their tile (the network's answer, which `facilityShortages` reads). */
  const dry = async (): Promise<Placed[]> => {
    const out: Placed[] = [];
    for (const b of civic) if ((await tileInfo(page, b)).water !== 1) out.push(b); // P4-02: 2 is piped but dry
    return out;
  };
  expect(await dry()).toEqual([]);
  const before = await snapshot(page);

  // The bulldozer over pumps, the last first, until a school or a clinic is left dry (demo-64 has more water
  // than it needs, and the network keeps it for the buildings nearest the pumps); the price is the one in
  // the tooltip. Since P3-10 the demo city has two pumps of 20 000 m³ for ~19 800 m³: one pump left still waters
  // nearly everyone, so the loop may take both.
  await selectTool(page, 'bulldoze');
  const removed: (Placed & { kind: 'water_pump' | 'water_tower' })[] = [];
  for (const pump of [...pumps].reverse()) {
    await aimAt(page, pump);
    await hoverTile(page, pump);
    await expect.poll(async () => (await preview(page))?.result.cost ?? 0).toBeGreaterThan(0);
    const cost = await tooltipCost(page);
    expect(await applyAt(page, pump)).toBe(cost);
    expect((await tileInfo(page, pump)).buildingInfo).toBeNull();
    removed.push(pump);
    if ((await dry()).length > 0) break;
  }
  const cut = await snapshot(page);
  expect(cut.water.supply).toBeLessThan(before.water.supply);
  expect(cut.water.demand).toBeGreaterThan(cut.water.supply);
  const stopped = await dry();
  expect(stopped.length).toBeGreaterThan(0);

  // The inspector of a dry school or clinic: working, and what it lacks; the services window counts it working.
  const victim = stopped[0]!;
  await inspect(page, victim);
  await expect(page.getByTestId('info-facility')).toHaveAttribute('data-status', 'working');
  await expect(page.getByTestId('info-shortages')).toContainText('Works without water');
  const service = (await snapshot(page)).selected!.building!.facility!.service!;
  await page.getByTestId('open-services').click();
  await expect(page.getByTestId(`service-${service}`)).not.toContainText('no water');
  await closeServices(page);

  // A month later: nothing stopped, so no alert of stopped buildings; homes and shops left without water are
  // a cause of the summary (playtest observation 3): since P4-07 their cause in the network — the pumps cover too
  // little, so the water radius shrank — with the share covered, its fix and the water map.
  await advance(page, 30);
  expect(await notificationsOf(page, 'facilities_stopped')).toEqual([]);
  await page.getByTestId('open-issues').click();
  const shortage = page.getByTestId('issue').and(page.locator('[data-code="water_radius_shrunk"]'));
  await expect(shortage).toContainText('Water radius shrunk');
  const now = await snapshot(page);
  const listed = now.issues!.find((p) => p.code === 'water_radius_shrunk')!;
  expect(listed.affected).toBeGreaterThan(0);
  expect(listed.detail.share).toBeLessThan(100);
  expect(now.issues!.some((p) => p.code === 'facility_not_working' && p.reason === 'no_water')).toBe(false);
  await shortage.getByTestId('issue-action').click();
  await expect(page.getByTestId('city-issues')).toHaveCount(0);
  expect(await snapshot(page)).toMatchObject({ tool: 'place-water_pump', overlay: 'water' });

  // Four pumps cost more than the town has left: a loan from the budget first (P3-03), then the pump tool again.
  const short = await funds(page);
  await page.getByTestId('open-budget').click();
  await expect(page.getByTestId('budget-panel')).toBeVisible();
  await page.getByTestId('budget-tab-loan').click();
  await page.getByTestId('take-loan').click();
  await expect.poll(() => funds(page)).toBeGreaterThan(short);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('budget-panel')).toHaveCount(0);
  // New pumps and towers where the old ones stood, for the previewed price: the buildings have water again.
  for (const pump of removed) {
    if ((await snapshot(page)).tool !== `place-${pump.kind}`) await selectTool(page, `place-${pump.kind}`);
    await aimAt(page, pump);
    await hoverTile(page, pump);
    await expect.poll(async () => (await preview(page))?.severity).toBe('ok');
    const pumpCost = await tooltipCost(page);
    expect(await applyAt(page, pump)).toBe(pumpCost);
    expect((await tileInfo(page, pump)).buildingInfo).toMatchObject({ kind: pump.kind, state: 'active' });
  }
  // New ones bring water back (P5-02: the demo city's wind turbines are funded to need with little spare, so a new
  // tower may wait for power; the supply is back above the cut one, and the schools and clinics have water).
  expect((await snapshot(page)).water.supply).toBeGreaterThan(cut.water.supply);
  expect(await dry()).toEqual([]);
  await inspect(page, victim);
  await expect(page.getByTestId('info-facility')).toHaveAttribute('data-status', 'working');
  await expect(page.getByTestId('info-shortages')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('service overload: a clinic with more patients than places, its marker and grade; a cut to 70% takes places and reach, 120% gives them back', async ({ page }) => {
  // demo-64 regrown by P5-03 (~7 600 residents, two clinics): the clinic at (29, 28) has more patients in its reach than
  // places even at 120 % — the overload the inspector marks and the services window counts. (P3-07's calm clinic that
  // runs out only at a cut needs more clinics than this city builds; the rule is unit-tested in services and
  // diagnostics.)
  test.slow();
  const errors = await boot(page, 'demo-64');
  const health = async () => (await snapshot(page)).services!.services.find((s) => s.service === 'health')!;
  const CUT = 70;

  await setFundingInBudget(page, 'health', 120);
  const base = await health();
  const built = base.nominal - (base.statuses.construction ?? 0) * CLINIC_PLACES;
  expect(base.capacity).toBeGreaterThan(built); // +10 % places at 120 % (AP-17)
  expect(base.unserved.over_capacity).toBeGreaterThan(0);
  const busy: Tile = { x: 29, y: 28 };
  await inspect(page, busy);
  const f = (await snapshot(page)).selected!.building!.facility!;
  expect(f.overloaded).toBe(true);
  expect(f.grade!).toBeLessThan(5);
  await expect(page.getByTestId('info-overloaded')).toBeVisible();
  await expect(page.getByTestId('building-funding-staff-level')).toHaveText('120%'); // the building window's slider (P3-13)

  // Funding to 70% in the budget window: 70 % of the places, and the ambulances reach 70 % as far (P3-07): more of
  // the city is out of reach.
  await setFundingInBudget(page, 'health', CUT);
  const half = await health();
  expect(half.capacity).toBe((built * CUT) / 100);
  expect(half.unserved.out_of_range).toBeGreaterThan(base.unserved.out_of_range);
  expect(half.grade!).toBeLessThanOrEqual(5);
  await page.getByTestId('open-services').click();
  await expect(page.getByTestId('service-health-grade')).toContainText(`${(Math.floor(half.grade! * 10) / 10).toFixed(1)} of 5`);
  await expect(page.getByTestId('service-health-capacity')).toContainText(`${count(half.capacity)} of ${count(half.nominal)}`);
  await expect(page.getByTestId('service-health-unserved').locator('[data-reason="out_of_range"]')).toContainText(count(half.unserved.out_of_range));
  await closeServices(page);
  await inspect(page, busy);
  await expect(page.getByTestId('building-funding-staff-level')).toHaveText(`${CUT}%`);

  // 120 % again, a month on: the places and the reach come back.
  await setFundingInBudget(page, 'health', 120);
  await advance(page, 30);
  const full = await health();
  expect(full.capacity).toBeGreaterThanOrEqual(base.capacity);
  expect(full.unserved.out_of_range).toBeLessThan(half.unserved.out_of_range);
  expect(errors).toEqual([]);
});

test('street waste: waste funding at 0% leaves waste by the buildings; the summary fix collects the backlog again', async ({ page }) => {
  // demo-64 on software WebGL: past the default minute under a full run beside P4-09's demo-64 network scenarios.
  test.slow();
  const errors = await boot(page, 'demo-64');
  const street = async () => (await snapshot(page)).services!.waste.street;
  await page.getByTestId('open-services').click();
  await expect(page.getByTestId('waste-street')).toHaveText('0 units');
  await closeServices(page);

  // Nothing collected for two months: the street backlog grows, one alert names the cause.
  await setFundingInBudget(page, 'waste', 0);
  const grown: number[] = [];
  for (let m = 0; m < 2; m++) {
    await advance(page, 30);
    grown.push(await street());
  }
  expect(grown[0]).toBeGreaterThan(0);
  expect(grown[1]).toBeGreaterThan(grown[0]!);
  await page.getByTestId('open-services').click();
  await expect(page.getByTestId('waste-street')).toHaveText(`${count(grown[1]!)} units`);
  await closeServices(page);
  const alerts = await notificationsOf(page, 'street_waste');
  expect(alerts.length).toBeGreaterThan(0);
  expect(alerts[0]!.params.cause).toBe('waste_unfunded');
  // The waste map shows it.
  await page.getByTestId('overlay-waste').click();
  await expect(page.getByTestId('overlay-legend')).toHaveAttribute('data-mode', 'waste');
  await expect.poll(async () => (await view(page)).overlay.mode).toBe('waste');

  // The city summary names the cause and opens the waste funding: back to 100% with the slider.
  await page.getByTestId('open-issues').click();
  const issue = page.getByTestId('issue').and(page.locator('[data-code="waste_unfunded"]'));
  await expect(issue).toContainText('Waste not collected: no funding');
  await issue.getByTestId('issue-action').click();
  await expect(page.getByTestId('budget-tab-funding')).toHaveAttribute('aria-selected', 'true');
  await page.getByTestId('funding-waste').fill('100');
  await expect(page.getByTestId('funding-level-waste')).toHaveText('100%');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('budget-panel')).toHaveCount(0);

  // Collection takes the old backlog too: less every month until the street is clean.
  let last = grown[1]!;
  for (let m = 0; m < 6 && last > 0; m++) {
    await advance(page, 30);
    const now = await street();
    expect(now, `month ${m + 1} after the fix`).toBeLessThan(last);
    last = now;
  }
  expect(last).toBe(0);
  await page.getByTestId('open-services').click();
  await expect(page.getByTestId('waste-street')).toHaveText('0 units');
  await closeServices(page);
  const recovered = await notificationsOf(page, 'recovered');
  expect(recovered.map((n) => String(n.params.items)).join(',')).toContain('street_waste');
  expect(errors).toEqual([]);
});

test('a landfill tile holding waste refuses the dezone tool; once intake stops it decomposes as the inspector said, then the tool takes it', async ({ page }) => {
  const errors = await boot(page, 'e2e-start');
  // The fullest tile: it loses the most a month (P3-09: 7 % of its contents, at most 15).
  const cell = await page.evaluate(() => {
    const c = window.__city!;
    const n = c.getSnapshot().mapSize;
    const l = [...c.getSim().waste.landfill].sort((a, b) => b.stored - a.stored || a.tile - b.tile)[0]!;
    return { x: l.tile % n, y: Math.floor(l.tile / n), tile: l.tile, stored: l.stored };
  });
  expect(cell.stored).toBeGreaterThan(0);
  const tile: Tile = { x: cell.x, y: cell.y };
  const stored = async () => (await page.evaluate(() => window.__city!.getSim().waste.landfill)).find((l) => l.tile === cell.tile)?.stored ?? 0;

  await inspect(page, tile);
  await expect(page.getByTestId('info-landfill-stored')).toContainText(`${count(cell.stored)} of`);
  await expect(page.getByTestId('info-landfill-dezone')).toContainText('Only once empty');
  // SC4's share with a ceiling, whether it takes waste or not (P3-09; the floor of P2-D41 is gone).
  await expect(page.getByTestId('info-landfill-decay')).toContainText('7% of its contents, at most 15 a month');

  // Dezone over it: refused with the reason, nothing paid, the waste stays.
  await selectTool(page, 'dezone');
  await hoverTile(page, tile);
  await expect.poll(async () => (await preview(page))?.issue).toBe('landfill_not_empty');
  await expect(page.getByTestId('tool-tooltip')).toContainText('The landfill still holds waste');
  expect(await applyAt(page, tile)).toBe(0);
  expect((await tileInfo(page, tile)).zone).toBe(4);
  expect(await stored()).toBe(cell.stored);

  // Waste funding at 0%: the landfill takes nothing more, and the inspector says when it is empty.
  await setFundingInBudget(page, 'waste', 0);
  await inspect(page, tile);
  await expect(page.getByTestId('info-landfill-intake')).toHaveText('Takes nothing: waste funding is 0%');
  const landfill = (await snapshot(page)).selected!.landfill!;
  await expect(page.getByTestId('info-landfill-decay')).toHaveText(`${count(landfill.decay)} units next month: 7% of its contents, at most 15 a month`);
  const promised = landfill.monthsToEmpty!;
  expect(promised).toBeGreaterThan(0);
  const when = promised < 24 ? `~${promised} month` : `~${Math.round(promised / 12)} years`;
  await expect(page.getByTestId('info-landfill-dezone')).toContainText(`empties in ${when}`);

  // A month before the promise it still holds a little; at the promise it is empty (the tail of 7 % is long:
  // the months go in one step each side of it).
  await advance(page, (promised - 1) * 30);
  expect(await stored()).toBeGreaterThan(0);
  await advance(page, 30);
  expect(await stored()).toBe(0);
  await inspect(page, tile);
  await expect(page.getByTestId('info-landfill-dezone')).toContainText('Empty: the zone can be removed with Dezone');

  // Now the dezone tool takes it for the previewed price.
  await selectTool(page, 'dezone');
  await hoverTile(page, tile);
  await expect.poll(async () => (await preview(page))?.issue ?? null).toBeNull();
  const cost = await tooltipCost(page);
  expect(await applyAt(page, tile)).toBe(cost);
  expect((await tileInfo(page, tile)).zone).toBe(0);
  expect(errors).toEqual([]);
});

test('a lot under a lowered density: the brush takes its footprint, the building stands a year later and grows no further', async ({ page }) => {
  const errors = await boot(page, 'demo-64');
  // P5-02: a home on a lot of several tiles on high density, above low density's stage 3.
  const big = await page.evaluate(() => {
    const c = window.__city!;
    const n = c.getSnapshot().mapSize;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const t = c.getTile(x, y)!;
        const b = t.buildingInfo;
        if (b && b.kind === 'R' && b.w * b.h > 1 && b.stage >= 4 && t.density === 3 && b.x === x && b.y === y && b.state === 'active') {
          return { x, y, w: b.w, h: b.h, id: b.id, level: b.stage };
        }
      }
    }
    return null;
  });
  expect(big, 'an active home on a larger lot').not.toBeNull();
  const corner: Tile = { x: big!.x + big!.w - 1, y: big!.y + big!.h - 1 };
  await inspect(page, corner);
  await expect(page.getByTestId('info-density')).toHaveAttribute('data-density', 'high');

  // The brush at low: a click on one tile of the lot lowers its whole footprint for the previewed price.
  await page.keyboard.press('5');
  expect((await snapshot(page)).tool).toBe('density');
  await selectZoneDensity(page, 'low');
  await hoverTile(page, corner);
  await expect.poll(async () => (await preview(page))?.okTiles.length).toBe(big!.w * big!.h);
  const cost = await tooltipCost(page);
  expect(await applyAt(page, corner)).toBe(cost);
  for (const t of [big!, corner]) expect((await tileInfo(page, t)).density).toBe(1);
  await inspect(page, corner);
  await expect(page.getByTestId('info-density')).toHaveAttribute('data-density', 'low');
  await expect(page.getByTestId('info-density-above')).toBeVisible();

  // A year on, the same building: not demolished, not shrunk, still above its lots' new limit.
  await advance(page, 360);
  expect((await tileInfo(page, corner)).buildingInfo).toMatchObject({ id: big!.id, w: big!.w, h: big!.h, stage: big!.level, state: 'active' });
  for (const t of [big!, corner]) expect((await tileInfo(page, t)).density).toBe(1);
  await inspect(page, corner);
  await expect(page.getByTestId('info-density-above')).toBeVisible();
  expect(errors).toEqual([]);
});

test('a local fire (e2e-fire): fires on, one month on the log reports the loss, its button finds the burnt house', async ({ page }) => {
  const errors = await boot(page, 'e2e-fire');
  // The fixture is a city of these rules with fires on (the New City default, P2-09) and no fire station;
  // fires break out at any size since P3-06 (~600 residents).
  const sim = await page.evaluate(() => window.__city!.getSim());
  expect(sim).toMatchObject({ options: { localFires: true }, firesAllowed: true });
  const house: Tile = { x: 18, y: 26 }; // pinned by tools/fixtures.test.ts (P5-03: a 1×3 lot)
  expect((await tileInfo(page, house)).buildingInfo).toMatchObject({ id: 82, kind: 'R', state: 'active' });
  await inspect(page, house);
  await expect(page.getByTestId('info-building')).toContainText('Active');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('info-panel')).toHaveCount(0);

  // Time to the outcome: the month closes with the fire.
  await advance(page, 30);
  const fire = await notificationsOf(page, 'fire_damaged');
  expect(fire).toHaveLength(1);
  expect(fire[0]!.tile).toEqual(house);
  expect((await tileInfo(page, house)).buildingInfo).toMatchObject({ id: 82, state: 'abandoned', abandonCause: 'fire' });

  // The log keeps it (a toast would be gone after 6 s): its button takes the camera to the house.
  await aimAt(page, { x: 4, y: 4 }, 30);
  await page.getByTestId('open-log').click();
  const entry = page.getByTestId('notification-entry').filter({ hasText: 'Fire: a building is lost' });
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText("In a fire station's reach most fires are put out");
  await entry.getByRole('button', { name: 'Show on the map' }).click();
  await expect.poll(async () => (await view(page)).target).toEqual({ x: house.x + 0.5, y: house.y + 0.5 });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('notification-log')).toHaveCount(0);

  // The inspector of the house: burnt out, abandoned, nobody lives there.
  await clickTile(page, house);
  await expect(page.getByTestId('info-coords')).toHaveText(`Tile ${house.x}, ${house.y}`);
  const info = page.getByTestId('info-building');
  await expect(info).toContainText('Burnt out in a local fire');
  await expect(info).toContainText('Abandoned');
  await expect(page.getByTestId('info-capacity')).toHaveText('0');
  expect(errors).toEqual([]);
});

test('a plant at the end of its life (P4-03, e2e-aging): the inspector shows its condition, it explodes at the close, the ruin is bulldozed and a new plant built', async ({ page }) => {
  // e2e-aging (P4-08): e2e-town-32 with its coal plant set to the last hundredth of its life by the fixture's recipe,
  // so the test needs no dev command.
  const errors = await boot(page, 'e2e-aging');
  const site: Tile = { x: 21, y: 24 }; // the town's coal plant, across the highway (fixtures/saves/README.md)
  const [plant] = await buildingsOfKind(page, 'coal_plant');
  expect(plant).toMatchObject({ x: site.x, y: site.y });
  const [house] = await buildingsOfKind(page, 'R');
  // It gives 2 MWh of its 6 000: the town is dark.
  expect((await tileInfo(page, house!)).power).not.toBe(1);

  // At the end of its life it gives almost nothing and costs almost three times its upkeep; the inspector says so.
  await inspect(page, site);
  await expect(page.getByTestId('info-condition')).toContainText('0% — less than a year left');
  await expect(page.getByTestId('info-condition')).toContainText('upkeep 300% of a new one');
  await page.keyboard.press('Escape');

  // The month closes (Mar 1, 20 days on): it explodes into a ruin, the news says what to do.
  await advance(page, 20);
  const news = await notificationsOf(page, 'plant_exploded');
  expect(news).toHaveLength(1);
  expect(news[0]).toMatchObject({ params: { kind: 'coal_plant' }, tile: site });
  expect((await tileInfo(page, site)).buildingInfo).toMatchObject({ id: plant!.id, state: 'abandoned', abandonCause: 'explosion' });
  expect((await tileInfo(page, house!)).power).not.toBe(1);
  expect((await snapshot(page)).power.supply).toBe(0);
  await inspect(page, site);
  await expect(page.getByTestId('info-ruin')).toHaveText('Ruin: exploded at the end of its life. Bulldoze it and build a new one');
  // The station window (P4-07): what replacing it costs — the bulldozer below charges exactly that.
  await expect(page.getByTestId('info-station-replace')).toHaveText('Bulldoze it ($450) and build a new one ($10,000): a new one starts as new');
  await expect(page.getByTestId('info-condition')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Bulldozed at the coal plant's demolition price (450), then a new plant on the same site: as new.
  await selectTool(page, 'bulldoze');
  expect(await applyAt(page, { x: site.x + 1, y: site.y + 1 })).toBe(450);
  expect((await tileInfo(page, site)).buildingInfo).toBeNull();
  await selectTool(page, 'place-coal_plant');
  await hoverTile(page, site);
  await expect.poll(async () => (await preview(page))?.cmd).toMatchObject({ type: 'placeBuilding', kind: 'coal_plant', x: site.x, y: site.y });
  await page.mouse.down();
  await page.mouse.up();
  expect((await tileInfo(page, site)).buildingInfo).toMatchObject({ kind: 'coal_plant', state: 'active' });
  expect((await tileInfo(page, house!)).power).toBe(1);
  await inspect(page, site);
  await expect(page.getByTestId('info-condition')).toContainText('100%');
  expect(errors).toEqual([]);
});
