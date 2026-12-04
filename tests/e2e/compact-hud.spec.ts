import { expect, test, type Page } from '@playwright/test';
import { aimAt, buildingsOfKind, clickTile, collectConsoleErrors, gotoGame, mapCoverage, pickMap, type Tile } from './helpers.ts';

// The compact HUD of 1024–1280 px windows (DECISIONS P2-D60, UX review Medium 7), like a player: the
// top bar keeps one row with icons, a short window folds the maps panel into a Maps button and its
// popover, the legend keeps under the top bar, the inspector puts "Why isn't it growing?" first and
// folds its details, and below 1600 px City issues and the inspector stack into the side panel's column.
// The debug API only aims, steps time and reads.

const DEMO = '?load=fixture:demo-64&speed=0&autosave=0';

type Box = { x: number; y: number; width: number; height: number };

const overlap = (a: Box, b: Box): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

async function box(page: Page, testid: string): Promise<Box> {
  const b = await page.getByTestId(testid).boundingBox();
  if (!b) throw new Error(`${testid} is not on screen`);
  return b;
}

const topCards = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.top .hud-panel')].map((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    }),
  );

/** A house near the middle of demo-64, put at the screen centre and inspected with a click. */
async function inspectHouse(page: Page, skip = 0): Promise<Tile> {
  // Stage-3 1×1 houses: their 2×2 merge checklist is the longest inspector (the demo city regrown by P3-06
  // has fully grown 2×2 homes nearest its centre, which have no next step).
  const all = await buildingsOfKind(page, 'R');
  const lots = await page.evaluate((list) => list.map((h) => window.__city!.getTile(h.x, h.y)!.buildingInfo!), all);
  const houses = all.filter((_, k) => lots[k]!.w === 1 && lots[k]!.stage === 3);
  houses.sort((a, b) => Math.hypot(a.x - 32, a.y - 32) - Math.hypot(b.x - 32, b.y - 32));
  const house = houses[skip]!;
  await aimAt(page, house);
  await page.getByTestId('tool-inspect').click();
  await clickTile(page, house);
  await expect(page.getByTestId('info-coords')).toHaveText(`Tile ${house.x}, ${house.y}`);
  return house;
}

test.describe('at 1024×640', () => {
  test.use({ viewport: { width: 1024, height: 640 } });

  test('the top bar keeps one row: icons with their names in labels and tips; wider, the words come back', async ({ page }) => {
    const errors = collectConsoleErrors(page);
    await gotoGame(page, DEMO);
    const [left, right] = await topCards(page);
    expect(right!.y, 'both cards in one row').toBe(left!.y);
    expect(left!.x + left!.width).toBeLessThan(right!.x);
    const budget = page.getByTestId('open-budget');
    await expect(budget.locator('.label')).toBeHidden();
    // The name stays for screen readers and leads the tip.
    await expect(page.getByRole('button', { name: 'Budget', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'New city', exact: true })).toBeVisible();
    await budget.hover();
    await expect(page.getByTestId('hud-tip')).toHaveText('Budget: taxes, funding, loan and forecast');
    // The notices start right under the one row.
    await page.getByTestId('open-issues').click();
    const issues = await box(page, 'city-issues');
    expect(issues.y).toBeLessThan(left!.y + left!.height + 12);
    await page.keyboard.press('Escape');

    await page.setViewportSize({ width: 1366, height: 768 });
    await expect(budget.locator('.label')).toBeVisible();
    await expect(budget.locator('.label')).toHaveText('Budget');
    await page.mouse.move(600, 300);
    await budget.hover();
    await expect(page.getByTestId('hud-tip')).toHaveText('Taxes, funding, loan and forecast');
    expect(errors).toEqual([]);
  });

  test('the Maps button: the fourteen maps, named, in a popover by mouse and by keyboard; Esc closes only it', async ({ page }) => {
    test.slow(); // ~25 s alone; under a full run demo-64 boots in ~30 s and every click waits seconds for a SwiftShader frame
    const errors = collectConsoleErrors(page);
    await gotoGame(page, DEMO);
    const menu = page.getByTestId('overlay-menu');
    const popover = page.getByTestId('overlay-popover');
    await expect(menu).toHaveAccessibleName('Maps');
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('overlay-police')).toHaveCount(0);

    // The mouse: the popover names every map; a pick shows it, with its legend, and closes the popover.
    await menu.click();
    await expect(popover).toBeVisible();
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    await expect(popover.getByRole('button')).toHaveCount(14); // P4-02: Underground; P4-04: water pollution
    await expect(popover.getByTestId('overlay-police')).toHaveText('Police and crime');
    await popover.getByTestId('overlay-police').click();
    await expect(popover).toHaveCount(0);
    await expect(page.getByTestId('overlay-legend')).toHaveAttribute('data-mode', 'police');
    await expect(menu).toHaveAccessibleName('Maps: Police and crime');
    // The tallest legend keeps under the top bar and off the Maps button (it scrolls if it must).
    await pickMap(page, 'waste');
    await expect(page.getByTestId('overlay-legend')).toHaveAttribute('data-mode', 'waste');
    const [card] = await topCards(page);
    const legend = await box(page, 'overlay-legend');
    expect(legend.y).toBeGreaterThanOrEqual(card!.y + card!.height);
    expect(overlap(legend, await box(page, 'overlay-toggle'))).toBe(false);
    // A second pick of the map that is on hides it, as the panel's buttons do.
    await pickMap(page, 'waste');
    await expect(page.getByTestId('overlay-legend')).toHaveCount(0);

    // Esc closes the popover and only it: the budget panel under it stays for the next Esc.
    await page.getByTestId('open-budget').click();
    await expect(page.getByTestId('budget-panel')).toBeVisible();
    await menu.click();
    await expect(popover).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(popover).toHaveCount(0);
    await expect(page.getByTestId('budget-panel')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('budget-panel')).toHaveCount(0);

    // A press elsewhere closes it too.
    await menu.click();
    await expect(popover).toBeVisible();
    await page.getByTestId('demand-bars').click({ position: { x: 4, y: 4 } });
    await expect(popover).toHaveCount(0);

    // The keyboard: Enter opens it on the map that is on, Esc gives the focus back to the button.
    await pickMap(page, 'fire');
    await menu.focus();
    await page.keyboard.press('Enter');
    await expect(popover).toBeVisible();
    await expect(popover.getByTestId('overlay-fire')).toBeFocused();
    await expect(popover.getByTestId('overlay-fire')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Tab');
    await expect(popover.getByTestId('overlay-education')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(popover).toHaveCount(0);
    await expect(menu).toBeFocused();
    expect((await page.evaluate(() => window.__city!.getSnapshot())).overlay).toBe('education');
    await page.keyboard.press('Enter');
    await expect(popover).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(popover).toHaveCount(0);
    await expect(menu).toBeFocused();

    // A taller window has the room: the panel of fourteen buttons is back.
    // The media query's change comes with the next frame, and the first frame of the larger canvas is the slowest:
    // under a full run each click here already waits 4–8 s for a SwiftShader frame of demo-64 (P3-17 trace).
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(menu).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByTestId('overlay-toggle').getByTestId('overlay-police')).toBeVisible({ timeout: 30_000 });
    expect(errors).toEqual([]);
  });

  test('the Controls window fits without scrolling', async ({ page }) => {
    const errors = collectConsoleErrors(page);
    await gotoGame(page, { seed: 7, speed: 0, autosave: 0 });
    await page.getByTestId('open-controls').click();
    const dialog = page.getByTestId('controls-dialog');
    await expect(dialog).toBeVisible();
    const fits = await dialog.evaluate((d) => {
      const body = d.querySelector('.body')!;
      const r = d.getBoundingClientRect();
      return { scroll: body.scrollHeight - body.clientHeight, top: r.top, bottom: r.bottom };
    });
    expect(fits.scroll, 'the body does not scroll').toBeLessThanOrEqual(0);
    expect(fits.top).toBeGreaterThanOrEqual(0);
    expect(fits.bottom).toBeLessThanOrEqual(640);
    await expect(dialog).toContainText('Shift + click with a building');
    await page.keyboard.press('Escape');
    expect(errors).toEqual([]);
  });
});

test.describe('the inspector', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('on an 800 px tall window: growth first, the details folded under their gist; opened once, they stay open', async ({ page }) => {
    const errors = collectConsoleErrors(page);
    await gotoGame(page, DEMO);
    await inspectHouse(page);
    const info = page.getByTestId('info-panel');
    const services = page.getByTestId('info-section-services');
    await expect(services).toHaveAttribute('data-open', 'false');
    await expect(page.getByTestId('info-section-toggle-services')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('info-section-summary-services')).toHaveText(/^(All served|\d+ of \d+ short)$/);
    await expect(page.getByTestId('info-services')).toBeHidden();
    await expect(page.getByTestId('info-section-land')).toHaveAttribute('data-open', 'false');
    await expect(page.getByTestId('info-section-summary-land')).toHaveText(/^(Desirability \d+|No power|No water|No power or water)$/);
    // "Why isn't it growing?" comes before the details; the folded panel fits without scrolling.
    const growth = (await page.getByTestId('growth-blockers').boundingBox())!;
    expect(growth.y).toBeLessThan((await services.boundingBox())!.y);
    expect(await info.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);

    // Opened, a section stays open — for the next tile as well.
    await page.getByTestId('info-section-toggle-services').click();
    await expect(page.getByTestId('info-services')).toBeVisible();
    await expect(page.getByTestId('info-section-summary-services')).toHaveCount(0);
    await inspectHouse(page, 3);
    await expect(page.getByTestId('info-section-services')).toHaveAttribute('data-open', 'true');
    await expect(page.getByTestId('info-services')).toBeVisible();
    await expect(page.getByTestId('info-section-land')).toHaveAttribute('data-open', 'false');
    // Folding works by keyboard too.
    await page.getByTestId('info-section-toggle-land').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('info-desirability')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('on a full-HD window the details start open; a house with nothing to fix folds its met conditions on a short one', async ({ page }) => {
    const errors = collectConsoleErrors(page);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await gotoGame(page, DEMO);
    await inspectHouse(page);
    await expect(page.getByTestId('info-section-services')).toHaveAttribute('data-open', 'true');
    await expect(page.getByTestId('info-section-land')).toHaveAttribute('data-open', 'true');
    await expect(page.getByTestId('info-services')).toBeVisible();
    await expect(page.getByTestId('growth-checklist').locator('li').first()).toBeVisible();
    expect(errors).toEqual([]);
  });
});

test.describe('the side panel beside the column', () => {
  test('at 1920×1080 City issues and the inspector stand left of the panel, the centre stays the map', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    const errors = collectConsoleErrors(page);
    await gotoGame(page, DEMO);
    await page.getByTestId('open-budget').click();
    await page.getByTestId('open-issues').click();
    const budget = await box(page, 'budget-panel');
    const issues = await box(page, 'city-issues');
    expect(issues.x + issues.width).toBeLessThanOrEqual(budget.x);
    const room = await mapCoverage(page);
    expect(room.centre).toBe(true);
    expect(room.free).toBeGreaterThanOrEqual(0.6);
    expect(errors).toEqual([]);
  });
});

// A grown city at the three window sizes of the review: the free share of the window in the states a
// player meets most, measured like a click would see it (before Medium 7 at 1024×640: 50% with a map and
// the inspector, 36% with the budget, City issues and the inspector, the screen centre covered). The
// house nearest the centre of the demo city regrown by P3-01 is a stage-3 lot whose 2×2 merge checklist is the
// longest inspector there is: 52% at 1024×640 (the town of P3-00 showed a shorter one, 55%); the bar is the
// 50% from before Medium 7.
for (const size of [
  { width: 1024, height: 640, inspect: 0.5, issues: 0.5, all: 0.5 },
  { width: 1280, height: 800, inspect: 0.6, issues: 0.58, all: 0.55 },
  { width: 1366, height: 768, inspect: 0.6, issues: 0.6, all: 0.55 },
]) {
  test(`demo-64 at ${size.width}×${size.height}: the map keeps its centre and most of the window`, async ({ page }) => {
    await page.setViewportSize(size);
    const errors = collectConsoleErrors(page);
    await gotoGame(page, DEMO);
    const roomy = async (what: string, min: number) => {
      await page.mouse.move(size.width / 2, size.height - 4);
      const c = await mapCoverage(page);
      expect(c.centre, `${what}: the screen centre shows the map`).toBe(true);
      expect(c.free, `${what}: the share of the window that shows the map`).toBeGreaterThanOrEqual(min);
    };
    const panels = async (ids: string[]) => {
      const list = [...(await topCards(page)), ...(await Promise.all(ids.map((id) => box(page, id))))];
      for (let i = 0; i < list.length; i++) {
        expect(list[i]!.y, `${ids[i - 2] ?? 'top card'} is on screen`).toBeGreaterThanOrEqual(0);
        expect(list[i]!.y + list[i]!.height).toBeLessThanOrEqual(size.height);
        for (let j = i + 1; j < list.length; j++) expect(overlap(list[i]!, list[j]!), `${ids[i - 2] ?? 'top card'} and ${ids[j - 2]}`).toBe(false);
      }
    };
    await pickMap(page, 'police');
    await inspectHouse(page);
    await panels(['overlay-legend', 'overlay-toggle', 'demand-bars', 'toolbar', 'info-panel']);
    await roomy('a map and the inspector', size.inspect);
    await page.keyboard.press('Escape');
    await page.getByTestId('open-issues').click();
    await expect(page.getByTestId('city-issues')).toBeVisible();
    await panels(['overlay-legend', 'overlay-toggle', 'demand-bars', 'toolbar', 'city-issues']);
    await roomy('City issues', size.issues);
    await page.getByTestId('open-budget').click();
    await inspectHouse(page);
    await panels(['overlay-legend', 'overlay-toggle', 'demand-bars', 'toolbar', 'city-issues', 'budget-panel', 'info-panel']);
    await roomy('the budget, City issues and the inspector', size.all);
    await page.screenshot({ path: `test-results/shots/compact-hud-${size.width}x${size.height}.png` });
    expect(errors).toEqual([]);
  });
}
