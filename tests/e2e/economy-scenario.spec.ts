import { expect, test, type Page } from '@playwright/test';
import {
  advance,
  clickTile,
  collectConsoleErrors,
  funds,
  gotoGame,
  highwayFrame,
  hoverTile,
  parseMoney,
  preview,
  selectTool,
  selectZoneDensity,
  settleChunks,
  snapshot,
  startDrag,
  tileInfo,
  type Tile,
} from './helpers.ts';

// The main player scenario of proto-3 (P3-17, PLAN K01, K03, K05, K07, K17): a new city with SimCity 4's
// $100,000 and 9 % taxes; streets and zones; a coal plant and a water pump; police, fire, a school, a clinic
// and a park, each for its SC4 price, with its SC4 upkeep in the tooltip; the school's staff and buses
// funded below 100 % in its building window; a loan of an amount typed by the player; the first month's
// statement line by line; an ordinance enacted and its monthly price on the next statement. Like a player:
// the New City dialog, the toolbar and palettes, the mouse on the map, the building window and the budget
// tabs. `window.__city` aims (tile → screen), steps time and reads state; it changes nothing. Seed 7 on
// 64×64 (the highway runs down column 29), paused while building: the town is the same on every run. It
// runs on the dev server and on the static build (`preview` project).

test.use({ viewport: { width: 1280, height: 800 } });

/**
 * SC4 prices and monthly upkeep at 100 % (`BALANCE.catalog`, balance-proto3.ts: SC4 files, research 01 and
 * BALANCE §16 P), the tools and the site of each building in the highway frame.
 */
const BUILDINGS = [
  { tool: 'place-coal_plant', kind: 'coal_plant', family: 'power', site: [24, -4], cost: 10_000, upkeep: 250 },
  { tool: 'place-water_pump', kind: 'water_pump', family: 'water', site: [14, -2], cost: 1_400, upkeep: 350 },
  { tool: 'place-park', kind: 'park', family: 'parks', site: [17, 1], cost: 40, upkeep: 5 },
  { tool: 'place-police_station', kind: 'police_station', family: 'police', site: [21, 1], cost: 250, upkeep: 125 },
  { tool: 'place-fire_station', kind: 'fire_station', family: 'fire', site: [21, 4], cost: 250, upkeep: 125 },
  { tool: 'place-primary_school', kind: 'primary_school', family: 'education', site: [21, 5], cost: 300, upkeep: 400 },
  { tool: 'place-clinic', kind: 'clinic', family: 'health', site: [18, 6], cost: 400, upkeep: 400 },
] as const;
const ROAD_COST = 10; // SC4 street, a tile (BALANCE.money.road, BALANCE §16 P)
const ZONE_COST_MEDIUM = 20; // SC4 medium-density zoning, a tile (BALANCE.money.zoneCost, P3-01)
/** The school's staff and buses (SC4: $300 of its $400 is staff, $100 buses). */
const SCHOOL = { staff: 80, buses: 60, upkeep: 300 * 0.8 + 100 * 0.6 };
/** A loan of an amount the player types: SC4's 8.5 % over 120 months, the payment floored (P3-03). */
const LOAN = { amount: 25_000, payment: 309 };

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

/** The statement's last-month column of the expense lines (EXPENSE_LINES order), as positive amounts. */
async function lastMonthLines(page: Page): Promise<Record<string, number>> {
  const rows = await page
    .getByTestId('budget-report')
    .locator('tbody tr.line')
    .evaluateAll((trs) => trs.map((r) => [r.getAttribute('data-testid')!.replace('statement-line-', ''), r.querySelectorAll('td')[1]?.textContent?.trim() ?? '']));
  return Object.fromEntries(rows.map(([line, cell]) => [line, Math.abs(parseMoney(cell!))]));
}

async function openBudget(page: Page, tab: 'overview' | 'funding' | 'ordinances' | 'loan'): Promise<void> {
  if ((await page.getByTestId('budget-panel').count()) === 0) await page.getByTestId('open-budget').click();
  await expect(page.getByTestId('budget-panel')).toBeVisible();
  await page.getByTestId(`budget-tab-${tab}`).click();
  await expect(page.getByTestId(`budget-tab-${tab}`)).toHaveAttribute('aria-selected', 'true');
}

async function closeBudget(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('budget-panel')).toHaveCount(0);
}

test('proto-3 city: SC4 prices and upkeep, building and bus funding, a loan of a typed amount, an ordinance, the statement line by line', async ({ page }) => {
  // ~30 mouse actions and the budget's tabs on software WebGL (frames up to ~2 s under a full run).
  test.setTimeout(180_000);
  const errors = collectConsoleErrors(page);

  await test.step('a new city through the New City dialog: $100,000 and 9% taxes', async () => {
    await gotoGame(page, { seed: 3, size: 32, speed: 0, autosave: 0 });
    await page.getByTestId('open-new-city').click();
    const dialog = page.getByTestId('new-city-dialog');
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId('new-city-start')).toHaveText('Every city starts with $100,000 and 9% taxes.');
    await page.getByTestId('new-city-name').fill('Ledger Bay');
    await page.getByTestId('new-city-seed').fill('7');
    await dialog.locator('label', { has: page.getByTestId('new-city-size-64') }).click();
    await page.getByTestId('new-city-create').click();
    await expect(dialog).toHaveCount(0);
    expect(await snapshot(page)).toMatchObject({ name: 'Ledger Bay', seed: 7, mapSize: 64, tick: 0, funds: 100_000, taxRates: { R: 9, C: 9, I: 9 } });
    await expect(page.getByTestId('hud-funds')).toHaveText('$100,000');
    await openBudget(page, 'overview');
    for (const zone of ['R', 'C', 'I']) await expect(page.getByTestId(`tax-rate-${zone}`)).toHaveText('9%');
    await closeBudget(page);
    await settleChunks(page);
  });

  const at = await highwayFrame(page);
  const site = (s: readonly [number, number]): Tile => at(s[0], s[1]);

  await test.step('two streets from the highway at the SC4 price a tile; medium R, C and I zones at the SC4 price a tile', async () => {
    await selectTool(page, 'road');
    for (const along of [14, 20]) {
      const before = await funds(page);
      await startDrag(page, at(along, 0), at(along, 12));
      await expect.poll(async () => (await preview(page))?.okTiles.length).toBe(12);
      const cost = await tooltipCost(page);
      expect(cost).toBe(12 * ROAD_COST);
      await page.mouse.up();
      expect(before - (await funds(page))).toBe(cost);
    }
    for (const [tool, a, b, code] of [
      ['zone-r', at(11, 1), at(13, 8), 1],
      ['zone-c', at(15, 1), at(16, 5), 2],
      ['zone-i', at(15, 7), at(16, 12), 3],
    ] as const) {
      await selectTool(page, tool);
      await selectZoneDensity(page, 'medium');
      const tiles = tilesOf(a, b);
      const before = await funds(page);
      await startDrag(page, a, b);
      await expect.poll(async () => (await preview(page))?.okTiles.length).toBe(tiles.length);
      const cost = await tooltipCost(page);
      expect(cost).toBe(tiles.length * ZONE_COST_MEDIUM);
      await page.mouse.up();
      expect(before - (await funds(page))).toBe(cost);
      expect(await tileInfo(page, a)).toMatchObject({ zone: code, density: 2 });
    }
  });

  await test.step('a coal plant, a water pump, a park, police, fire, a school and a clinic: SC4 price in the palette, the tooltip and the charge; SC4 upkeep in the tooltip', async () => {
    for (const b of BUILDINGS) {
      await selectTool(page, b.tool);
      await expect(page.getByTestId(`tool-palette-${b.family}`).getByTestId(`tool-${b.tool}`)).toContainText(`$${b.cost.toLocaleString('en-US')}`);
      const at = site(b.site);
      await hoverTile(page, at);
      await expect.poll(async () => (await preview(page))?.cmd).toMatchObject({ type: 'placeBuilding', kind: b.kind, x: at.x, y: at.y });
      await expect.poll(async () => (await preview(page))?.severity).not.toBe('error');
      expect(await tooltipCost(page), b.kind).toBe(b.cost);
      await expect(page.getByTestId('tool-tooltip')).toContainText(`+$${b.upkeep}/month upkeep`);
      const before = await funds(page);
      await page.mouse.down();
      await page.mouse.up();
      expect(before - (await funds(page)), b.kind).toBe(b.cost);
      expect((await tileInfo(page, at)).buildingInfo, b.kind).toMatchObject({ kind: b.kind, x: at.x, y: at.y });
    }
    await page.keyboard.press('Escape'); // back to inspect
    const s = await snapshot(page);
    expect(s.power.supply).toBeGreaterThan(0);
    expect(s.water.supply).toBeGreaterThan(0);
  });

  await test.step('the school window: staff at 80% and buses at 60% — fewer pupils, a shorter reach, a smaller upkeep', async () => {
    const school = site(BUILDINGS[5].site);
    await clickTile(page, school);
    const window = page.getByTestId('building-funding');
    await expect(window).toBeVisible();
    await expect(page.getByTestId('building-funding-upkeep')).toContainText('$400/mo');
    await expect(page.getByTestId('building-funding-gives')).toContainText('500 pupils, 24 tiles');
    await page.getByTestId('building-funding-staff').fill(String(SCHOOL.staff));
    await expect(page.getByTestId('building-funding-staff-level')).toHaveText(`${SCHOOL.staff}%`);
    await page.getByTestId('building-funding-fleet').fill(String(SCHOOL.buses));
    await expect(page.getByTestId('building-funding-fleet-level')).toHaveText(`${SCHOOL.buses}%`);
    await expect(page.getByTestId('building-funding-gives')).toContainText('400 pupils');
    await expect(page.getByTestId('building-funding-upkeep')).toContainText(`$${SCHOOL.upkeep}/mo`);
    expect((await tileInfo(page, school)).buildingInfo).toMatchObject({ funding: SCHOOL.staff, fleetFunding: SCHOOL.buses });
    // The focus is on a slider (its keys are its own): the inspector's close button.
    await page.getByTestId('info-panel').getByRole('button', { name: 'Close' }).click();
    await expect(page.getByTestId('info-panel')).toHaveCount(0);
  });

  let interest = 0;
  await test.step('a loan of $25,000 typed into the amount: its payment before the button, drawn once', async () => {
    await openBudget(page, 'loan');
    const amount = page.getByTestId('loan-amount');
    await amount.fill(String(LOAN.amount));
    await amount.press('Enter');
    await expect(page.getByTestId('take-loan')).toHaveText(`Take loan of $${LOAN.amount.toLocaleString('en-US')}`);
    await expect(page.getByTestId('loan-payment')).toHaveText(`$${LOAN.payment}`);
    await expect(page.getByTestId('loan-chart')).toBeVisible();
    const before = await funds(page);
    await page.getByTestId('take-loan').click();
    await expect(page.getByTestId('loan-active')).toBeVisible();
    expect((await funds(page)) - before).toBe(LOAN.amount);
    const loan = (await snapshot(page)).budget!.loan;
    expect(loan.next.interest + loan.next.principal).toBe(LOAN.payment);
    interest = loan.next.interest;
    expect(interest).toBe(Math.round((LOAN.amount * 0.085) / 12)); // the first month's interest
    await closeBudget(page);
  });

  await test.step('the first month closes: each expense line of the statement is the SC4 upkeep at its funding, the loan interest apart', async () => {
    await advance(page, 30);
    await openBudget(page, 'overview');
    const lines = await lastMonthLines(page);
    expect(lines).toEqual({
      roads: 2, // 24 street tiles at SC4's §0.10 a month (BALANCE.money.road), rounded once a month (K02)
      power: 250,
      water: 350,
      police: 125,
      fire: 125,
      education: SCHOOL.upkeep,
      health: 400,
      parks: 5,
      waste: 0,
      ordinances: 0,
      loanInterest: interest,
    });
    const last = (await snapshot(page)).lastMonth!;
    expect(last.expenses).toMatchObject(lines);
    await expect(page.getByTestId('statement-draw')).toContainText(`$${LOAN.amount.toLocaleString('en-US')}`);
  });

  await test.step('an ordinance from the second month: Youth Curfew for its price, its monthly price on the next statement', async () => {
    await page.getByTestId('budget-tab-ordinances').click();
    const curfew = page.getByTestId('ordinance-curfew');
    await expect(curfew).toHaveAttribute('data-state', 'available');
    const shown = (await snapshot(page)).budget!.ordinances.items.find((o) => o.id === 'curfew')!;
    expect(shown.enactCost).toBe(10); // SC4 Youth Curfew Act: §10 to enact (BALANCE.ordinances, research 02 E)
    const before = await funds(page);
    await page.getByTestId('ordinance-toggle-curfew').click();
    await expect(curfew).toHaveAttribute('data-state', 'in_force');
    expect(before - (await funds(page))).toBe(shown.enactCost);
    await expect(page.getByTestId('ordinances-summary')).toContainText('1 in force');
    // Its monthly price is 40 + 0.002 a resident: read it on the month's last day, as the close books it.
    await advance(page, 29);
    const monthly = (await snapshot(page)).budget!.ordinances.monthly;
    expect(monthly).toBeGreaterThanOrEqual(40);
    await advance(page, 1);
    await page.getByTestId('budget-tab-overview').click();
    expect((await lastMonthLines(page)).ordinances).toBe(monthly);
    expect((await snapshot(page)).lastMonth!.expenses.ordinances).toBe(monthly);
    await closeBudget(page);
  });

  expect(errors).toEqual([]);
});
