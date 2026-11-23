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

test('resource outage: bulldozed water pumps stop civic buildings; the summary leads to new pumps and they work again', async ({ page }) => {
  const errors = await boot(page, 'demo-64');
  const pumps = await buildingsOfKind(page, 'water_pump');
  expect(pumps.length).toBeGreaterThan(1);
  // Police and fire work without water (P3-05, P3-06): the buildings a dry network stops are schools and clinics.
  const civic = (await Promise.all(CIVIC.filter((k) => k !== 'police_station' && k !== 'fire_station').map((k) => buildingsOfKind(page, k)))).flat();
  /** Civic buildings without water on their tile (the network's answer, which `facilityStatus` reads). */
  const dry = async (): Promise<Placed[]> => {
    const out: Placed[] = [];
    for (const b of civic) if ((await tileInfo(page, b)).water === 0) out.push(b);
    return out;
  };
  expect(await dry()).toEqual([]);
  const before = await snapshot(page);

  // The bulldozer over pumps, the last first, until the water supply drops below the demand (demo-64 has
  // more than it needs: one pump less may not be enough); the price is the one in the tooltip.
  await selectTool(page, 'bulldoze');
  const removed: Placed[] = [];
  for (const pump of [...pumps].reverse()) {
    await aimAt(page, pump);
    await hoverTile(page, pump);
    await expect.poll(async () => (await preview(page))?.result.cost ?? 0).toBeGreaterThan(0);
    const cost = await tooltipCost(page);
    expect(await applyAt(page, pump)).toBe(cost);
    expect((await tileInfo(page, pump)).buildingInfo).toBeNull();
    removed.push(pump);
    const s = await snapshot(page);
    if (s.water.demand > s.water.supply) break;
  }
  expect(removed.length).toBeLessThan(pumps.length);
  const cut = await snapshot(page);
  expect(cut.water.supply).toBeLessThan(before.water.supply);
  expect(cut.water.demand).toBeGreaterThan(cut.water.supply);
  const stopped = await dry();
  expect(stopped.length).toBeGreaterThan(0);

  // The inspector of a stopped building says why and what fixes it; the services window counts it.
  const victim = stopped[0]!;
  await inspect(page, victim);
  await expect(page.getByTestId('info-facility')).toHaveAttribute('data-status', 'no_water');
  await expect(page.getByTestId('info-fix')).toHaveText('Build a water pump');
  const service = (await snapshot(page)).selected!.building!.facility!.service!;
  await page.getByTestId('open-services').click();
  await expect(page.getByTestId(`service-${service}`)).toContainText('no water');
  await closeServices(page);

  // A month later: one alert for the cause, however many buildings it stops; the summary has its fix.
  await advance(page, 30);
  const alerts = await notificationsOf(page, 'facilities_stopped');
  expect(alerts).toHaveLength(1);
  // The month's growth may leave more of them dry than right after the bulldozer: count them at the close.
  const dryNow = await dry();
  expect(dryNow.length).toBeGreaterThanOrEqual(stopped.length);
  expect(alerts[0]!.params).toMatchObject({ reason: 'no_water', count: dryNow.length });
  await page.getByTestId('open-issues').click();
  const issue = page.getByTestId('issue').and(page.locator('[data-reason="no_water"]'));
  await expect(issue).toContainText('Civic buildings without water');
  // Homes and shops left without water are a cause of their own, with the water map (playtest observation 3).
  const shortage = page.getByTestId('issue').and(page.locator('[data-code="water_shortage"]'));
  await expect(shortage).toContainText('Buildings without water');
  const now = await snapshot(page);
  const listed = now.issues!.find((p) => p.code === 'water_shortage')!;
  expect(listed.detail).toMatchObject({ supply: now.water.supply, demand: now.water.demand });
  expect(listed.detail.without).toBeGreaterThan(0);
  await shortage.getByTestId('issue-action').click();
  await expect(page.getByTestId('city-issues')).toHaveCount(0);
  expect(await snapshot(page)).toMatchObject({ tool: 'place-water', overlay: 'water' });
  await page.getByTestId('open-issues').click();
  await issue.getByTestId('issue-action').click();
  await expect(page.getByTestId('city-issues')).toHaveCount(0);
  expect((await snapshot(page)).tool).toBe('place-water');

  // New pumps where the old ones stood, for the previewed price: the buildings have water again.
  for (const pump of removed) {
    await aimAt(page, pump);
    await hoverTile(page, pump);
    await expect.poll(async () => (await preview(page))?.severity).toBe('ok');
    const pumpCost = await tooltipCost(page);
    expect(await applyAt(page, pump)).toBe(pumpCost);
    expect((await tileInfo(page, pump)).buildingInfo).toMatchObject({ kind: 'water_pump', state: 'active' });
  }
  expect((await snapshot(page)).water.supply).toBe(before.water.supply);
  expect(await dry()).toEqual([]);
  await inspect(page, victim);
  await expect(page.getByTestId('info-facility')).toHaveAttribute('data-status', 'working');

  // The next close sums the recovery up once; the stop is not announced again.
  await advance(page, 30);
  const recovered = await notificationsOf(page, 'recovered');
  expect(recovered.map((n) => String(n.params.items)).join(',')).toContain('stopped:no_water');
  expect(await notificationsOf(page, 'facilities_stopped')).toHaveLength(1);
  expect(errors).toEqual([]);
});

test('service overload: clinics at 50% funding run out of places; full funding gives them back', async ({ page }) => {
  // Three clinics, eleven month closes, every clinic inspected and four budget visits on software WebGL:
  // ~56 s alone, past the default minute under a full run (P3-04 and P3-05 saw it time out there).
  test.slow();
  const errors = await boot(page, 'demo-64');
  const health = async () => (await snapshot(page)).services!.services.find((s) => s.service === 'health')!;

  // demo-64 starts short of clinic places: City issues points there, and its fix — clinics by the worst
  // place, for the previewed price — gives the city room to spare. Three clinics since P3-00, each by the
  // worst place the core names at that moment: the regrown demo city (~12 000 residents) is short in more
  // than one district and outgrows one clinic within the months below. The city then grows into them for
  // nine months, past the alerts' cooldown, so that a new overload is news again.
  expect((await health()).unserved.over_capacity).toBeGreaterThan(0);
  await page.getByTestId('open-issues').click();
  const short = page.locator('[data-testid="issue"][data-code="service_over_capacity"][data-service="health"]');
  await expect(short).toContainText('Health care: no places left');
  const worstNow = async (): Promise<number | null> =>
    (await snapshot(page)).issues?.find((p) => p.code === 'service_over_capacity' && p.service === 'health')?.exampleTile ?? null;
  let worst = (await worstNow())!;
  await short.getByTestId('issue-action').last().click();
  expect(await snapshot(page)).toMatchObject({ tool: 'place-hospital', overlay: 'health', overlayView: 'coverage' });
  for (let k = 0; k < 3; k++) {
    // The nearest free, unzoned 2×2 with a road in reach (reading the map only to aim the mouse).
    const spot = await page.evaluate((tile) => {
      const c = window.__city!;
      const n = c.getSnapshot().mapSize;
      const ex = { x: tile % n, y: Math.floor(tile / n) };
      let best: { x: number; y: number; d: number } | null = null;
      for (let y = 0; y < n - 1; y++) {
        for (let x = 0; x < n - 1; x++) {
          let free = true;
          let road = false;
          for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
            const t = c.getTile(x + dx, y + dy)!;
            if (t.zone !== 0 || t.road !== 0 || t.building !== 0) free = false;
            if (t.access === 1) road = true;
          }
          const d = Math.max(Math.abs(x - ex.x), Math.abs(y - ex.y));
          if (free && road && (!best || d < best.d)) best = { x, y, d };
        }
      }
      return best;
    }, worst);
    expect(spot, 'room for a clinic near the overloaded one').not.toBeNull();
    const site: Tile = { x: spot!.x, y: spot!.y };
    await aimAt(page, site);
    await hoverTile(page, site);
    await expect.poll(async () => (await preview(page))?.cmd).toEqual({ type: 'placeBuilding', kind: 'clinic', x: site.x, y: site.y });
    expect((await preview(page))!.warnings).toEqual([]);
    const clinicCost = await tooltipCost(page);
    expect(await applyAt(page, site)).toBe(clinicCost);
    worst = (await worstNow()) ?? worst;
  }
  // The demo city's player cut health to 80 % in a lean month (as regrown by P3-05): the player funds the
  // clinics in full again, so the city has all the places it built.
  if ((await snapshot(page)).funding.health < 100) await setFundingInBudget(page, 'health', 100);
  // Month by month: the alerts look at the city once per batch of time, and the cooldown counts months.
  for (let m = 0; m < 9; m++) await advance(page, 30);

  const base = await health();
  expect(base.capacity).toBe(base.nominal);
  expect(base.unserved.over_capacity).toBeLessThan(0.02 * base.demand); // no overload alert now

  // A clinic that has places to spare now (the inspector's overload marker is the core's rule) — the one with
  // the most need in its reach, so that half its places will not do (P3-03: the regrown demo city has calm
  // clinics whose need half the places still cover).
  let calm: Placed | null = null;
  let most = 0;
  let halfPlaces = 0;
  for (const h of await buildingsOfKind(page, 'clinic')) {
    await inspect(page, h);
    const f = (await snapshot(page)).selected!.building!.facility!;
    if (!f.overloaded && (f.demandInReach ?? 0) > most) {
      calm = h;
      most = f.demandInReach ?? 0;
      halfPlaces = f.nominal / 2;
    }
  }
  expect(calm, 'a clinic with places to spare').not.toBeNull();
  expect(most, 'need in reach of the calm clinic').toBeGreaterThan(halfPlaces);
  await inspect(page, calm!);
  await expect(page.getByTestId('info-overloaded')).toHaveCount(0);

  // Funding to 50% in the budget window: half the capacity, the rest of the need goes unserved.
  await setFundingInBudget(page, 'health', 50);
  const half = await health();
  expect(half.capacity).toBe(base.nominal / 2);
  expect(half.unserved.over_capacity).toBeGreaterThan(0.05 * half.demand);
  await page.getByTestId('open-services').click();
  await expect(page.getByTestId('service-health-capacity')).toContainText(`${count(half.capacity)} of ${count(half.nominal)}`);
  await expect(page.getByTestId('service-health-unserved').locator('[data-reason="over_capacity"]')).toContainText(count(half.unserved.over_capacity));
  await closeServices(page);
  await inspect(page, calm!);
  await expect(page.getByTestId('info-overloaded')).toBeVisible();
  await expect(page.getByTestId('info-funding')).toHaveText('50%');

  // The month close announces the overload once, with the service and its unserved residents.
  await advance(page, 30);
  const overload = (await notificationsOf(page, 'service_overloaded')).filter((n) => n.params.service === 'health');
  expect(overload).toHaveLength(1);
  expect(Number(overload[0]!.params.units)).toBeGreaterThan(0.05 * base.demand);

  // Full funding again: the places come back, the marker goes, the next close says it is resolved.
  await setFundingInBudget(page, 'health', 100);
  const full = await health();
  expect(full.capacity).toBe(base.nominal);
  expect(full.unserved.over_capacity).toBeLessThan(0.02 * full.demand);
  await inspect(page, calm!);
  await expect(page.getByTestId('info-overloaded')).toHaveCount(0);
  await advance(page, 30);
  const recovered = await notificationsOf(page, 'recovered');
  expect(recovered.map((n) => String(n.params.items)).join(',')).toContain('overload:health');
  expect(errors).toEqual([]);
});

test('street waste: waste funding at 0% leaves waste by the buildings; the summary fix collects the backlog again', async ({ page }) => {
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
  const cell = await page.evaluate(() => {
    const c = window.__city!;
    const n = c.getSnapshot().mapSize;
    const l = c.getSim().waste.landfill.find((x) => x.stored > 0)!;
    return { x: l.tile % n, y: Math.floor(l.tile / n), tile: l.tile, stored: l.stored };
  });
  expect(cell.stored).toBeGreaterThan(0);
  const tile: Tile = { x: cell.x, y: cell.y };
  const stored = async () => (await page.evaluate(() => window.__city!.getSim().waste.landfill)).find((l) => l.tile === cell.tile)?.stored ?? 0;

  await inspect(page, tile);
  await expect(page.getByTestId('info-landfill-stored')).toContainText(`${count(cell.stored)} of`);
  await expect(page.getByTestId('info-landfill-dezone')).toContainText('Only once empty');
  // While it can take waste it loses only its share; the floor is for months it takes none (P2-D41).
  await expect(page.getByTestId('info-landfill-decay')).toContainText('in a month it takes no waste');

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
  await expect(page.getByTestId('info-landfill-decay')).toHaveText(
    `${count(landfill.decayIdle)} units next month: 1.5% of its contents, at least 25 while it takes no waste`,
  );
  const promised = landfill.monthsToEmpty!;
  expect(promised).toBeGreaterThan(0);
  await expect(page.getByTestId('info-landfill-dezone')).toContainText(`empties in ~${promised} month`);

  let months = 0;
  while ((await stored()) > 0 && months < promised + 2) {
    await advance(page, 30);
    months += 1;
  }
  expect(await stored()).toBe(0);
  expect(months).toBe(promised);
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

test('a 2×2 under a lowered density: the brush takes its footprint, the building stands a year later and grows no further', async ({ page }) => {
  const errors = await boot(page, 'demo-64');
  const big = await page.evaluate(() => {
    const c = window.__city!;
    const n = c.getSnapshot().mapSize;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const b = c.getTile(x, y)!.buildingInfo;
        if (b && b.kind === 'R' && b.w === 2 && b.x === x && b.y === y && b.state === 'active') return { x, y, id: b.id, level: b.level };
      }
    }
    return null;
  });
  expect(big, 'an active 2×2 home').not.toBeNull();
  const corner: Tile = { x: big!.x + 1, y: big!.y + 1 };
  await inspect(page, corner);
  await expect(page.getByTestId('info-density')).toHaveAttribute('data-density', 'high');

  // The brush at low: a click on one tile of the 2×2 lowers its whole footprint for the previewed price.
  await page.keyboard.press('5');
  expect((await snapshot(page)).tool).toBe('density');
  await selectZoneDensity(page, 'low');
  await hoverTile(page, corner);
  await expect.poll(async () => (await preview(page))?.okTiles.length).toBe(4);
  const cost = await tooltipCost(page);
  expect(await applyAt(page, corner)).toBe(cost);
  for (const t of [big!, corner]) expect((await tileInfo(page, t)).density).toBe(1);
  await inspect(page, corner);
  await expect(page.getByTestId('info-density')).toHaveAttribute('data-density', 'low');
  await expect(page.getByTestId('info-density-above')).toBeVisible();

  // A year on, the same building: not demolished, not shrunk, still above its lots' new limit.
  await advance(page, 360);
  expect((await tileInfo(page, corner)).buildingInfo).toMatchObject({ id: big!.id, w: 2, h: 2, level: big!.level, state: 'active' });
  for (const t of [big!, corner]) expect((await tileInfo(page, t)).density).toBe(1);
  await inspect(page, corner);
  await expect(page.getByTestId('info-density-above')).toBeVisible();
  expect(errors).toEqual([]);
});

test('a local fire (e2e-fire): fires on, one month on the log reports the loss, its button finds the burnt house', async ({ page }) => {
  const errors = await boot(page, 'e2e-fire');
  // The fixture is a city of these rules with fires on (the New City default, P2-09) and no fire station;
  // fires break out at any size since P3-06 (~970 residents, below the penalty ramp).
  const sim = await page.evaluate(() => window.__city!.getSim());
  expect(sim).toMatchObject({ options: { localFires: true }, firesAllowed: true });
  const house: Tile = { x: 26, y: 26 }; // pinned by tools/fixtures.test.ts
  expect((await tileInfo(page, house)).buildingInfo).toMatchObject({ id: 140, kind: 'R', state: 'active' });
  await inspect(page, house);
  await expect(page.getByTestId('info-building')).toContainText('Active');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('info-panel')).toHaveCount(0);

  // Time to the outcome: the month closes with the fire.
  await advance(page, 30);
  const fire = await notificationsOf(page, 'fire_damaged');
  expect(fire).toHaveLength(1);
  expect(fire[0]!.tile).toEqual(house);
  expect((await tileInfo(page, house)).buildingInfo).toMatchObject({ id: 140, state: 'abandoned', abandonCause: 'fire' });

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
