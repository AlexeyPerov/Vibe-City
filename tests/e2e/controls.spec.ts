import { expect, test, type Page } from '@playwright/test';
import {
  aimAt,
  buildingsOfKind,
  clickTile,
  collectConsoleErrors,
  funds,
  gotoGame,
  highwayFrame,
  hoverTile,
  parseMoney,
  preview,
  selectFamilyTool,
  snapshot,
  tileInfo,
} from './helpers.ts';

// The proto-3 tools and management windows (P3-13), like a player: the family palettes, the ordinances tab,
// a loan picked from the presets, the building window's funding sliders and the New City dialog. Each
// action with the mouse and the HUD buttons; the debug API only aims, reads state and moves time. The
// full scenario of the stage is P3-17's.

test.use({ viewport: { width: 1280, height: 800 } });

async function boot(page: Page, query: string): Promise<string[]> {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, query);
  return errors;
}

test('palettes: a kind of each new family for the price in its tile and tooltip', async ({ page }) => {
  const errors = await boot(page, '?seed=7&speed=0&autosave=0');
  const at = await highwayFrame(page);
  // A wind turbine (2×1) from the power palette, a police post (1×1) and a secondary school (4×4).
  for (const [family, tool, kind, site, price] of [
    ['power', 'place-wind_turbine', 'wind_turbine', at(12, 2), 500],
    ['police', 'place-police_post', 'police_post', at(16, 2), 80],
    ['education', 'place-secondary_school', 'secondary_school', at(20, 2), 1_050],
    ['water', 'place-water_tower', 'water_tower', at(26, 2), 150],
  ] as const) {
    await selectFamilyTool(page, family, tool);
    await expect(page.getByTestId(`tool-${tool}`)).toContainText(`$${price.toLocaleString('en-US')}`);
    await hoverTile(page, site);
    await expect.poll(async () => (await preview(page))?.cmd).toMatchObject({ type: 'placeBuilding', kind, x: site.x, y: site.y });
    const cost = parseMoney(await page.getByTestId('tool-cost').textContent());
    expect(cost, kind).toBe(price);
    const before = await funds(page);
    await page.mouse.down();
    await page.mouse.up();
    expect(before - (await funds(page)), kind).toBe(cost);
    expect((await tileInfo(page, site)).buildingInfo, kind).toMatchObject({ kind });
  }
  // The power palette names its own pollution: none for the wind turbine, the coal plant's in its tooltip.
  await selectFamilyTool(page, 'power', 'place-coal_plant');
  await hoverTile(page, at(32, -6));
  await expect(page.getByTestId('tool-tooltip')).toContainText('Air pollution +200 on its tiles, fading out at 16 tiles');
  await page.keyboard.press('Escape');
  expect(errors).toEqual([]);
});

test('budget: ordinances enacted and repealed with their buttons, a loan from the presets, the marks of the sliders', async ({ page }) => {
  test.slow(); // demo-64, a month close and four budget tabs on software WebGL: 50–80 s under a full run (P3-17)
  const errors = await boot(page, '?load=fixture:demo-64&speed=0&autosave=0');
  await page.getByTestId('open-budget').click();
  await expect(page.getByTestId('budget-panel')).toBeVisible();
  // Taxes: the neutral rate is marked, the 90-day memory said in words.
  await expect(page.getByTestId('tax-R-mark')).toBeVisible();
  await expect(page.getByTestId('tax-memory-hint')).toContainText('90 days');

  await page.getByTestId('budget-tab-ordinances').click();
  // demo-64 (P3-15) has eight ordinances its player enacted: Neighborhood Watch among them (it has police).
  const inForce = (await snapshot(page)).budget!.ordinances.items.filter((o) => o.enacted).length;
  expect(inForce).toBeGreaterThan(0);
  await expect(page.getByTestId('ordinances-summary')).toContainText(`${inForce} in force`);
  const watch = page.getByTestId('ordinance-neighborhood_watch');
  await expect(watch).toHaveAttribute('data-state', 'in_force');
  const shown = (await snapshot(page)).budget!.ordinances.items.find((o) => o.id === 'neighborhood_watch')!;
  // Repealed with its button, then enacted again: each at its one-off price.
  let before = await funds(page);
  await page.getByTestId('ordinance-toggle-neighborhood_watch').click();
  await expect(watch).toHaveAttribute('data-state', 'available');
  expect(before - (await funds(page))).toBe(shown.repealCost);
  await expect(page.getByTestId('ordinances-summary')).toContainText(`${inForce - 1} in force`);
  before = await funds(page);
  await page.getByTestId('ordinance-toggle-neighborhood_watch').click();
  await expect(watch).toHaveAttribute('data-state', 'in_force');
  expect(before - (await funds(page))).toBe(shown.enactCost);
  await expect(page.getByTestId('ordinances-summary')).toContainText(`${inForce} in force`);
  // Methane capture needs a landfill and a gas plant the demo city does not have: the reason, no button.
  await expect(page.getByTestId('ordinance-state-landfill_gas')).toContainText('Needs');
  await expect(page.getByTestId('ordinance-toggle-landfill_gas')).toBeDisabled();
  // The month close books its monthly price on the Ordinances line. The price is per resident, and the
  // city grows during the month: compare with the price the tab shows on the month's last day. Prices that follow
  // a department's upkeep move by the wear the close adds first (P4-03): a dollar at most.
  await page.evaluate(() => window.__city!.step(29));
  const monthly = (await snapshot(page)).budget!.ordinances.monthly;
  await page.evaluate(() => window.__city!.step(1));
  expect(Math.abs((await snapshot(page)).lastMonth!.expenses.ordinances - monthly)).toBeLessThanOrEqual(1);
  before = await funds(page);
  await page.getByTestId('ordinance-toggle-neighborhood_watch').click();
  await expect(watch).toHaveAttribute('data-state', 'available');
  expect(before - (await funds(page))).toBe(shown.repealCost);

  // A loan of 50 000 from the presets: payment, overpayment and the chart before the button.
  await page.getByTestId('budget-tab-loan').click();
  await page.getByTestId('loan-preset-50000').click();
  await expect(page.getByTestId('take-loan')).toHaveText('Take loan of $50,000');
  await expect(page.getByTestId('loan-overpayment')).toContainText('interest in all');
  await expect(page.getByTestId('loan-chart')).toBeVisible();
  before = await funds(page);
  await page.getByTestId('take-loan').click();
  expect((await funds(page)) - before).toBe(50_000);

  // Funding: the 100 % mark on every slider.
  await page.getByTestId('budget-tab-funding').click();
  await expect(page.getByTestId('funding-police-mark')).toBeVisible();
  await page.keyboard.press('Escape');
  expect(errors).toEqual([]);
});

test('the building window: staff and bus funding of one building, with the preview of what it gives', async ({ page }) => {
  const errors = await boot(page, '?load=fixture:demo-64&speed=0&autosave=0');
  const [school] = await buildingsOfKind(page, 'primary_school');
  await aimAt(page, school!);
  await clickTile(page, school!);
  const window = page.getByTestId('building-funding');
  await expect(window).toBeVisible();
  await expect(page.getByTestId('building-funding-staff-level')).toHaveText('100%');
  await expect(page.getByTestId('building-funding-fleet-level')).toHaveText('100%');
  await expect(page.getByTestId('building-funding-gives')).toContainText('500 pupils, 24 tiles');
  await page.getByTestId('building-funding-staff').fill('50');
  await expect(page.getByTestId('building-funding-gives')).toContainText('250 pupils');
  await page.getByTestId('building-funding-fleet').fill('50');
  await expect(page.getByTestId('building-funding-gives')).toContainText('12 tiles');
  const b = (await tileInfo(page, school!)).buildingInfo!;
  expect(b).toMatchObject({ funding: 50, fleetFunding: 50 });
  const upkeep = (await snapshot(page)).selected!.building!.funding!.upkeep;
  await expect(page.getByTestId('building-funding-upkeep')).toContainText(`$${upkeep}/mo`);
  expect(upkeep).toBe(200); // 300 staff + 100 buses, both at 50 %
  await page.keyboard.press('Escape');
  expect(errors).toEqual([]);
});

test('New City: no difficulty, the start money said', async ({ page }) => {
  const errors = await boot(page, '?seed=7&speed=0&autosave=0');
  await page.getByTestId('open-new-city').click();
  await expect(page.getByTestId('new-city-dialog')).toBeVisible();
  await expect(page.getByTestId('new-city-start')).toHaveText('Every city starts with $100,000 and 9% taxes.');
  await page.getByTestId('new-city-create').click();
  await expect(page.getByTestId('new-city-dialog')).toHaveCount(0);
  expect((await snapshot(page)).funds).toBe(100_000);
  expect(errors).toEqual([]);
});
