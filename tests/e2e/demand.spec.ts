import { expect, test, type Page } from '@playwright/test';
import type { ZoneKey } from '../../src/core/types.ts';
import { formatSigned, roundToSum } from '../../src/ui/format.ts';
import { demandTexts } from '../../src/ui/i18n/demand.ts';
import {
  advance,
  aimAt,
  buildingsOfKind,
  clickTile,
  collectConsoleErrors,
  dragTiles,
  gotoGame,
  highwayFrame,
  hoverTile,
  mapCoverage,
  NEW_PLAYER,
  pickMap,
  preview,
  selectFamilyTool,
  selectTool,
  settleChunks,
  snapshot,
  type Tile,
  waitForCameraIdle,
} from './helpers.ts';

// Why demand is what it is (UX review Medium 5): a click on a demand bar opens the demand panel next to
// the bars — the terms of the core's formula for the target of the next month close, where demand is
// heading and what to do about its main driver. Like a player: the mouse on the bars, the panel and the
// map; the debug API only steps time, aims and reads the snapshot the panel must agree with.

const panel = (page: Page) => page.getByTestId('demand-panel');

const overlap = (a: { x: number; y: number; width: number; height: number }, b: typeof a): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** Whether the map (the canvas, not a panel) is what the mouse would hit at a point. */
const onMap = (page: Page, p: { x: number; y: number }): Promise<boolean> =>
  page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.id === 'game', [p.x, p.y]);

/**
 * The open panel shows the paused game's explanation of `zone`: each term of the snapshot in its order,
 * whole numbers within 1 of the value that add up to the target, the bars' value, the hint of the driver.
 */
async function expectPanelShows(page: Page, zone: ZoneKey) {
  await expect(panel(page)).toHaveAttribute('data-zone', zone);
  const s = await snapshot(page);
  const why = s.demandWhy;
  const z = why.zones[zone];
  const rows = panel(page).getByTestId('demand-term');
  await expect(rows).toHaveCount(z.terms.length);
  const shown = roundToSum(z.terms.map((t) => t.value));
  for (let k = 0; k < z.terms.length; k++) {
    const term = z.terms[k]!;
    await expect(rows.nth(k)).toHaveAttribute('data-term', term.key);
    await expect(rows.nth(k).getByTestId('demand-term-value')).toHaveText(formatSigned(shown[k]!));
    await expect(rows.nth(k)).toContainText(demandTexts.termLabel(term.key, why, zone));
    expect(Math.abs(shown[k]! - term.value), term.key).toBeLessThan(1);
  }
  expect(shown.reduce((a, v) => a + v, 0)).toBe(Math.round(z.target) || 0);
  await expect(panel(page).getByTestId('demand-target')).toHaveText(formatSigned(z.target));
  await expect(panel(page).getByTestId('demand-now')).toHaveText(formatSigned(s.demand[zone]));
  await expect(page.getByTestId(`demand-${zone}`)).toHaveAttribute('data-value', String(Math.round(s.demand[zone])));
  await expect(panel(page).getByTestId('demand-course')).toHaveText(demandTexts.course(z.target, z.next));
  await expect(panel(page).getByTestId('demand-hint')).toContainText(demandTexts.hint(why, zone));
  return z;
}

test.describe('at 1280×800', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('a young town of homes without jobs: R demand split into its terms, the hint asks for jobs, the fix picks the zone', async ({ page }) => {
    test.slow(); // a town built by mouse and up to 18 month closes on software WebGL: ~55 s under a full run, past the minute since P5-03
    const errors = collectConsoleErrors(page);
    await gotoGame(page, { seed: 7, speed: 0, autosave: 0 });
    await settleChunks(page);
    const at = await highwayFrame(page);
    await selectTool(page, 'road');
    await dragTiles(page, at(14, 0), at(14, 12));
    await selectTool(page, 'zone-r');
    await dragTiles(page, at(11, 1), at(13, 8));
    await dragTiles(page, at(15, 1), at(17, 8));
    // Nothing is built without power (P3-08): a coal plant across the highway, far beyond its 16 tiles of smoke.
    await selectTool(page, 'place-coal_plant');
    const plant = at(45, -4);
    await hoverTile(page, plant);
    await expect.poll(async () => (await preview(page))?.cmd).toMatchObject({ type: 'placeBuilding', kind: 'coal_plant', x: plant.x, y: plant.y });
    await expect.poll(async () => (await preview(page))?.severity).toBe('ok');
    await page.mouse.down();
    await page.mouse.up();
    expect((await snapshot(page)).power.supply).toBeGreaterThan(0);
    // Power goes by lines, not along the highway (P4-01): a line from the plant to 4 tiles of the homes.
    await selectFamilyTool(page, 'power', 'power-line');
    await dragTiles(page, at(44, -2), at(21, -2));
    expect((await page.evaluate(() => window.__city!.getSnapshot().stats.powerGrids.length))).toBe(1);
    await selectTool(page, 'inspect');
    // Homes grow while nobody has a job: housing demand heads below zero.
    let months = 0;
    while ((await snapshot(page)).demandWhy.zones.R.driver?.sign !== -1 && months < 18) {
      await advance(page, 30);
      months += 1;
    }
    const before = await snapshot(page);
    expect(before.population).toBeGreaterThan(80);
    expect(before.jobs).toBe(0);
    expect(before.demandWhy.zones.R.driver).toMatchObject({ term: 'balance', sign: -1 });

    // The bar's tooltip already names the main reason.
    await page.getByTestId('demand-bar-R').hover();
    await expect(page.getByTestId('hud-tip')).toContainText('Homes want jobs: zone commercial or industrial.');

    await page.getByTestId('demand-bar-R').click();
    await expect(panel(page)).toBeVisible();
    await expect(page.getByTestId('demand-bar-R')).toHaveAttribute('aria-expanded', 'true');
    const R = await expectPanelShows(page, 'R');
    expect(R.target).toBeLessThan(0);
    expect(R.terms.find((t) => t.key === 'balance')!.value).toBeLessThan(0);
    await expect(panel(page).getByTestId('demand-term').first()).toContainText(
      `0 jobs and the city's staff want ${Math.round(before.demandWhy.zones.R.wanted).toLocaleString('en-US')} residents of their wealth; there are ${Math.round(before.demandWhy.zones.R.have).toLocaleString('en-US')}`,
    );
    // A working power plant: no cap of a town without power is listed (P3-08: without one nothing would grow).
    await expect(panel(page).locator('li[data-term="no_power"]')).toHaveCount(0);
    await expect(panel(page).getByTestId('demand-hint')).toHaveText(/Homes want jobs: zone commercial or industrial\./);

    // Another bar switches the panel to its zone: shops are wanted.
    await page.getByTestId('demand-bar-C').click();
    const C = await expectPanelShows(page, 'C');
    expect(C.driver).toEqual({ term: 'balance', sign: 1, fix: 'zone_C' });
    await expect(panel(page).getByTestId('demand-hint')).toContainText('Residents want shops: zone commercial.');
    // The same bar again closes it; Esc closes it and leaves the tool.
    await page.getByTestId('demand-bar-C').click();
    await expect(panel(page)).toHaveCount(0);
    await page.getByTestId('demand-bar-R').click();
    await expect(panel(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel(page)).toHaveCount(0);
    expect((await snapshot(page)).tool).toBe('inspect');

    // The fix: the zone tool that brings jobs; the panel steps aside for the map.
    await page.getByTestId('demand-bar-R').click();
    const fix = before.demandWhy.zones.R.driver!.fix!;
    expect(['zone_C', 'zone_I']).toContain(fix);
    await expect(panel(page).getByTestId('demand-fix')).toHaveText(demandTexts.fixLabels[fix]);
    await panel(page).getByTestId('demand-fix').click();
    const tool = fix === 'zone_C' ? 'zone-c' : 'zone-i';
    await expect(page.getByTestId(`tool-${tool}`)).toHaveAttribute('aria-pressed', 'true');
    await expect(panel(page)).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('demo-64: each zone as the snapshot says; high industry taxes become the driver, the fix opens the budget', async ({ page }) => {
    test.slow(); // demo-64, three demand panels and the budget on software WebGL: 40–70 s under a full run (P3-17)
    const errors = collectConsoleErrors(page);
    await gotoGame(page, '?load=fixture:demo-64&speed=0&autosave=0');
    await page.getByTestId('demand-bar-I').click();
    const I = await expectPanelShows(page, 'I');
    expect(I.driver).toEqual({ term: 'balance', sign: 1, fix: 'zone_I' });
    await expect(panel(page).getByTestId('demand-hint')).toContainText('Industry has buyers: zone industrial.');
    for (const zone of ['R', 'C'] as const) {
      await panel(page).getByTestId(`demand-tab-${zone}`).click();
      await expectPanelShows(page, zone);
    }
    await panel(page).getByTestId('demand-close').click();
    await expect(panel(page)).toHaveCount(0);

    // The budget and the demand panel take turns.
    await page.getByTestId('open-budget').click();
    await expect(page.getByTestId('budget-panel')).toBeVisible();
    await page.getByTestId('tax-I').fill('20');
    await expect(page.getByTestId('tax-rate-I')).toHaveText('20%');
    await page.getByTestId('demand-bar-I').click();
    await expect(page.getByTestId('budget-panel')).toHaveCount(0);
    const taxed = await expectPanelShows(page, 'I');
    // A raise acts on demand at once (P3-03): −350 % of the balance beats industry's buyers.
    expect(taxed.taxRate).toBe(20);
    expect(taxed.demandRate).toBe(20);
    expect(taxed.terms.find((t) => t.key === 'tax')!.value).toBeLessThan(-I.terms.find((t) => t.key === 'balance')!.value);
    expect(taxed.driver).toEqual({ term: 'tax', sign: -1, fix: 'taxes' });
    await expect(panel(page).locator('li[data-term="tax"]')).toContainText('Tax 20%');
    await expect(panel(page).locator('li[data-term="tax"]')).toContainText('Above 9% holds industry back: -350% of the balance above');
    await expect(panel(page).getByTestId('demand-hint')).toContainText('Taxes at 20% hold industry back: lower them in the budget.');
    await panel(page).getByTestId('demand-fix').click();
    await expect(page.getByTestId('budget-panel')).toBeVisible();
    await expect(panel(page)).toHaveCount(0);
    await expect(page.getByTestId('tax-I')).toHaveValue('20');
    // The Controls window has the bars among the mouse actions.
    await page.getByTestId('open-controls').click();
    await expect(page.getByTestId('controls-dialog')).toContainText(/Click a demand bar\s*Why that zone's demand is what it is/);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('controls-dialog')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

// Demand caps (P5-04): a city without parks whose medium-wealth homes stand at their cap of 2 000 — the panel names
// the cap, lists each kind's cap, and its fix picks the plaza; a plaza placed with the mouse lifts the cap by 4 000.
test('a capped city: the cap holds homes back, the fix picks a plaza, the plaza raises the cap (P5-04)', async ({ page }) => {
  test.slow(); // a 64×64 city and a few month closes on software WebGL
  await page.setViewportSize({ width: 1280, height: 800 });
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { load: 'fixture:e2e-capped', speed: 0, autosave: 0 });
  await settleChunks(page);
  const before = await snapshot(page);
  const r2 = before.demandWhy.zones.R.types.find((k) => k.type === 'R2')!;
  expect(r2.capped).toBe(true);
  expect(before.demandWhy.zones.R.driver).toEqual({ term: 'cap', sign: -1, fix: 'park' });

  await page.getByTestId('demand-bar-R').click();
  await expect(panel(page)).toBeVisible();
  await expectPanelShows(page, 'R');
  const capRow = panel(page).locator('li[data-term="cap"]');
  await expect(capRow).toContainText('Demand caps');
  await expect(capRow).toContainText(`R$$ ${Math.round(r2.cap!.used).toLocaleString('en-US')} of ${Math.round(r2.cap!.cap).toLocaleString('en-US')}`);
  await expect(panel(page).getByTestId('demand-hint')).toContainText('Homes reached their cap: build parks or plazas to raise it.');
  // Each kind with its cap, used of cap; shops have none.
  await panel(page).getByTestId('demand-kinds').locator('summary').click();
  const row = (type: string) => panel(page).locator(`[data-testid="demand-type"][data-type="${type}"]`);
  await expect(row('R2')).toHaveAttribute('data-capped', 'true');
  await expect(row('R2')).toHaveAttribute('data-cap', String(Math.round(r2.cap!.cap)));
  await expect(row('R2').getByTestId('demand-type-cap')).toHaveText(demandTexts.typeCap(r2));

  // The fix: the plaza tool with its map.
  await expect(panel(page).getByTestId('demand-fix')).toHaveText('Build a plaza');
  await panel(page).getByTestId('demand-fix').click();
  await expect(page.getByTestId('tool-place-plaza')).toHaveAttribute('aria-pressed', 'true');
  await expect(panel(page)).toHaveCount(0);

  // A free 2×2 by a road connected to the highway (aiming: read the tiles).
  const spot = await page.evaluate(() => {
    const c = window.__city!;
    const n = c.getSnapshot().mapSize;
    const free = (x: number, y: number) => {
      const t = c.getTile(x, y);
      return t !== null && t.road === 0 && t.zone === 0 && t.building === 0 && t.powerLine === 0 && t.access === 1;
    };
    for (let y = 1; y < n - 2; y++) for (let x = 1; x < n - 2; x++) if (free(x, y) && free(x + 1, y) && free(x, y + 1) && free(x + 1, y + 1)) return { x, y };
    return null;
  });
  expect(spot).not.toBeNull();
  await aimAt(page, spot!);
  await waitForCameraIdle(page);
  await hoverTile(page, spot!);
  await expect.poll(async () => (await preview(page))?.severity).toBe('ok');
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(async () => (await buildingsOfKind(page, 'plaza')).length).toBe(1);
  // Built within a month or two; working, it relieves 4 000 at full parks funding (BALANCE §12).
  let after = await snapshot(page);
  for (let months = 0; months < 4 && after.demandWhy.zones.R.types.find((k) => k.type === 'R2')!.cap!.relief.parks === 0; months++) {
    after = await advance(page, 30);
  }
  const lifted = after.demandWhy.zones.R.types.find((k) => k.type === 'R2')!;
  expect(lifted.cap!.relief.parks).toBe(4000 * (after.funding.parks / 100));
  expect(lifted.capped).toBe(false);
  await page.getByTestId('demand-bar-R').click();
  await panel(page).getByTestId('demand-kinds').locator('summary').click();
  await expect(row('R2')).toHaveAttribute('data-cap', String(Math.round(lifted.cap!.cap)));
  await expect(panel(page).locator('li[data-term="cap"]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

// A new player's browser: the panel keeps off the first steps checklist, the maps panel and its legend,
// the toolbar and its palettes, the inspector and City issues, and leaves the screen centre to the map.
test.describe('layout', () => {
  test.use({ storageState: NEW_PLAYER });

  for (const size of [
    { width: 1024, height: 640, free: 0.44 },
    { width: 1280, height: 800, free: 0.58 },
    { width: 1366, height: 768, free: 0.58 },
  ]) {
    test(`layout at ${size.width}×${size.height}: the demand panel keeps off the HUD panels and the map centre`, async ({ page }) => {
      await page.setViewportSize(size);
      const errors = collectConsoleErrors(page);
      await gotoGame(page, { seed: 7, speed: 0, autosave: 0 });
      const boxes = (ids: string[]) =>
        page.evaluate((list) => {
          const rect = (el: Element | null | undefined, what: string) => {
            if (!el) throw new Error(`${what} is not on screen`);
            const r = el.getBoundingClientRect();
            return { what, x: r.x, y: r.y, width: r.width, height: r.height };
          };
          const cards = document.querySelectorAll('.top .hud-panel');
          return [rect(cards[0], 'top card 1'), rect(cards[1], 'top card 2'), ...list.map((id) => rect(document.querySelector(`[data-testid="${id}"]`), id))];
        }, ids);
      const check = async (ids: string[]) => {
        const panels = await boxes(['demand-panel', ...ids]);
        for (let i = 0; i < panels.length; i++) {
          const p = panels[i]!;
          expect(p.x, `${p.what} is on screen`).toBeGreaterThanOrEqual(0);
          expect(p.y, `${p.what} is on screen`).toBeGreaterThanOrEqual(0);
          expect(p.x + p.width, `${p.what} is on screen`).toBeLessThanOrEqual(size.width);
          expect(p.y + p.height, `${p.what} is on screen`).toBeLessThanOrEqual(size.height);
          for (let j = i + 1; j < panels.length; j++) expect(overlap(p, panels[j]!), `${p.what} and ${panels[j]!.what}`).toBe(false);
        }
      };
      const centre = { x: size.width / 2, y: size.height / 2 };
      /** The screen centre and at least `size.free` of the window show the map (UX review Medium 7). */
      const roomy = async (what: string) => {
        const c = await mapCoverage(page);
        expect(c.centre, `${what}: the screen centre shows the map`).toBe(true);
        expect(c.free, `${what}: the share of the window that shows the map`).toBeGreaterThanOrEqual(size.free);
      };
      await expect(page.getByTestId('first-steps')).toBeVisible();
      await page.getByTestId('demand-bar-R').click();
      await expect(panel(page)).toBeVisible();
      expect(await onMap(page, centre), 'the screen centre shows the map').toBe(true);
      await check(['toolbar', 'demand-bars', 'overlay-toggle', 'first-steps']);
      await roomy('the demand panel');
      // Inspecting a tile right of the centre: the info panel at the right, the checklist above it.
      const spot = { x: size.width * 0.6, y: size.height * 0.6 };
      const tile = (await page.evaluate(([x, y]) => window.__city!.screenToTile(x!, y!), [spot.x, spot.y])) as Tile;
      await clickTile(page, tile);
      await expect(page.getByTestId('info-panel')).toBeVisible();
      await check(['toolbar', 'demand-bars', 'overlay-toggle', 'info-panel']);
      // A service map: its legend tops the column at the left, the panel stands right of it.
      await pickMap(page, 'police');
      await check(['toolbar', 'demand-bars', 'overlay-toggle', 'overlay-legend', 'info-panel']);
      await roomy('the demand panel, a map and the info panel');
      // The palettes and the density picker above the toolbar: the panel rises above them. Each family
      // opens its map; the legend keeps under the top bar (it scrolls if it must, UX review Medium 7).
      for (const family of ['police', 'parks', 'power', 'waste'] as const) {
        await page.getByTestId(`tool-family-${family}`).click();
        await check(['toolbar', `tool-palette-${family}`, 'demand-bars', 'overlay-toggle', 'overlay-legend']);
        await roomy(`the demand panel and the ${family} palette`);
      }
      await page.getByTestId('tool-zone-r').click();
      await check(['toolbar', 'zone-density', 'demand-bars', 'overlay-toggle']);
      // City issues at the right.
      await page.getByTestId('open-issues').click();
      await expect(page.getByTestId('city-issues')).toBeVisible();
      await check(['toolbar', 'zone-density', 'demand-bars', 'overlay-toggle', 'city-issues']);
      expect(await onMap(page, centre), 'the screen centre shows the map').toBe(true);
      await roomy('the demand panel and City issues');
      await page.screenshot({ path: `test-results/shots/demand-panel-${size.width}x${size.height}.png` });
      // Esc closes the demand panel first, then City issues.
      await page.keyboard.press('Escape');
      await expect(panel(page)).toHaveCount(0);
      await expect(page.getByTestId('city-issues')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('city-issues')).toHaveCount(0);
      // The side panel and the demand panel take turns: the right column beside it would reach the panel.
      await page.getByTestId('demand-bar-C').click();
      await page.getByTestId('open-services').click();
      await expect(page.getByTestId('services-panel')).toBeVisible();
      await expect(panel(page)).toHaveCount(0);
      await page.getByTestId('demand-bar-C').click();
      await expect(panel(page)).toBeVisible();
      await expect(page.getByTestId('services-panel')).toHaveCount(0);
      expect(errors).toEqual([]);
    });
  }
});
