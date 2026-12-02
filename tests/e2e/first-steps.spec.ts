import { expect, test, type Page } from '@playwright/test';
import { FIRST_STEPS_DONE, FIRST_STEPS_STORAGE_KEY } from '../../src/ui/first-steps-memory.ts';
import {
  clickTile,
  collectConsoleErrors,
  dragTiles,
  gotoGame,
  highwayFrame,
  hoverTile,
  mapCoverage,
  NEW_PLAYER,
  preview,
  settleChunks,
  snapshot,
  waitForGame,
  type Tile,
} from './helpers.ts';

// The "First steps" checklist of a new city (P2-D49), as a new player meets it: a browser with nothing in
// localStorage (the other specs run as a returning player who closed it, playwright.config.ts). The
// player builds from the checklist's buttons (each picks the tool and its map) and the mouse on the map;
// the steps tick themselves off from the city, in any order. `window.__city` only aims, reads the state
// and opens the fixture. Seed 7 on 64×64: the highway runs down column 29.

test.use({ viewport: { width: 1280, height: 800 }, storageState: NEW_PLAYER });

const STEPS = ['road', 'homes', 'jobs', 'power', 'water', 'clock'] as const;

const panel = (page: Page) => page.getByTestId('first-steps');
const stored = (page: Page) => page.evaluate((key) => localStorage.getItem(key), FIRST_STEPS_STORAGE_KEY);

async function expectDone(page: Page, done: readonly string[]): Promise<void> {
  for (const id of STEPS) await expect(page.getByTestId(`first-step-${id}`), id).toHaveAttribute('data-done', String(done.includes(id)));
  await expect(page.getByTestId('first-steps-count')).toHaveText(`${done.length} of ${STEPS.length}`);
}

/** A step's button: picks the tool (lit on the toolbar) and the map that goes with it. */
async function pick(page: Page, action: string, tool: string, map: string): Promise<void> {
  await page.getByTestId(`first-step-action-${action}`).click();
  await expect(page.getByTestId(`tool-${tool}`)).toHaveAttribute('aria-pressed', 'true');
  expect(await snapshot(page)).toMatchObject({ tool, overlay: map });
}

/** Hovers `site` with a building tool until the preview is there and fine, then clicks. */
async function placeAt(page: Page, site: Tile, kind: string): Promise<void> {
  await hoverTile(page, site);
  await expect.poll(async () => (await preview(page))?.cmd).toMatchObject({ type: 'placeBuilding', kind, x: site.x, y: site.y });
  await expect.poll(async () => (await preview(page))?.severity).not.toBe('error');
  await page.mouse.down();
  await page.mouse.up();
}

test('a new city: the steps from the checklist in any order, the next one explained, then "all set" and gone for good', async ({ page }) => {
  test.slow(); // six steps by mouse, a reload and 12 s of real time: ~34 s alone, over 60 s under a full run (P4-05)
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { seed: 7, speed: 0, autosave: 0 });
  await settleChunks(page);
  await expect(panel(page)).toBeVisible();
  await expectDone(page, []);
  await expect(page.getByTestId('first-steps-why')).toContainText('Only roads connected to it count');
  await expect(page.getByTestId('first-steps-skip')).toHaveText('Skip tutorial');
  const at = await highwayFrame(page);

  // A plant first, by the highway (its road access). Since P4-01 the power step needs a zoned lot in a powered grid:
  // not done yet, and the next step is still the road.
  await pick(page, 'place-coal_plant', 'place-coal_plant', 'power');
  await placeAt(page, at(24, -4), 'coal_plant');
  await expectDone(page, []);
  await expect(page.getByTestId('first-step-road')).toHaveClass(/next/);

  await pick(page, 'road', 'road', 'access');
  await dragTiles(page, at(14, 0), at(14, 12));
  await expectDone(page, ['road']);
  await expect(page.getByTestId('first-steps-why')).toContainText('Residential (R) zones within 3 tiles');

  // Zone tools have no map of their own: the access map the road tool opened closes with it.
  await page.getByTestId('first-step-action-zone-r').click();
  await expect(page.getByTestId('tool-zone-r')).toHaveAttribute('aria-pressed', 'true');
  expect((await snapshot(page)).overlay).toBe('none');
  await dragTiles(page, at(11, 1), at(13, 4));
  await expectDone(page, ['road', 'homes']);

  await page.getByTestId('first-step-action-zone-i').click();
  await expect(page.getByTestId('tool-zone-i')).toHaveAttribute('aria-pressed', 'true');
  await dragTiles(page, at(15, 7), at(16, 12));
  await expectDone(page, ['road', 'homes', 'jobs']);
  await expect(page.getByTestId('first-steps-why')).toContainText('draw a line from the plant to your zones');

  // The power line from the plant to the homes (the step's second button): power is done.
  await pick(page, 'power-line', 'power-line', 'power');
  await dragTiles(page, at(23, -2), at(17, -2));
  await expectDone(page, ['road', 'homes', 'jobs', 'power']);

  await pick(page, 'place-water_pump', 'place-water_pump', 'water');
  await placeAt(page, at(14, -2), 'water_pump');
  await expectDone(page, ['road', 'homes', 'jobs', 'power', 'water']);
  await expect(page.getByTestId('first-steps-why')).toContainText('Space');

  // Inspecting a tile: only the next step stays, above the info panel and clear of it.
  await page.getByTestId('tool-inspect').click();
  await clickTile(page, at(12, 2));
  await expect(page.getByTestId('info-panel')).toBeVisible();
  await expect(panel(page)).toHaveAttribute('data-compact', 'true');
  await expect(panel(page).locator('li')).toHaveCount(1);
  await expect(page.getByTestId('first-steps-skip')).toBeVisible(); // skipping stays one click away
  const steps = (await panel(page).boundingBox())!;
  const info = (await page.getByTestId('info-panel').boundingBox())!;
  expect(steps.y + steps.height).toBeLessThanOrEqual(info.y);
  const room = await mapCoverage(page);
  expect(room.centre, 'the screen centre shows the map').toBe(true);
  expect(room.free, 'the share of the window that shows the map').toBeGreaterThanOrEqual(0.7);

  // The clock: the last step. "All set" with the tips, finished in this browser at once.
  expect(await stored(page)).toBeNull();
  await page.getByTestId('first-step-action-play').click();
  expect((await snapshot(page)).speed).toBe(1);
  await expect(page.getByTestId('first-steps-done')).toContainText('All set');
  await expect(page.getByTestId('first-steps-done')).toContainText('City issues');
  await expect(page.getByTestId('first-steps-skip')).toHaveText('Close');
  expect(await stored(page)).toBe(FIRST_STEPS_DONE);
  // It goes by itself once the pointer is off it (12 s of real time).
  await page.mouse.move(400, 600);
  await expect(panel(page)).toHaveCount(0, { timeout: 30_000 });

  // The next visit, another new city: no checklist.
  await page.reload();
  await waitForGame(page);
  expect((await snapshot(page)).tick).toBe(0);
  await expect(panel(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('"Skip tutorial" midway hides it for good in this browser at once; City issues takes its place for a while; Controls brings it back', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { seed: 7, speed: 1, autosave: 0 });
  await expect(panel(page)).toBeVisible();
  await expectDone(page, ['clock']); // the clock runs from the start here

  // City issues and the log take the top of the column while they are open.
  await page.getByTestId('open-issues').click();
  await expect(page.getByTestId('city-issues')).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
  await page.getByTestId('open-issues').click();
  await expect(panel(page)).toBeVisible();

  // One click, no question asked, and the game goes on: no dialog, the clock still runs.
  const skip = page.getByTestId('first-steps-skip');
  await expect(skip).toHaveText('Skip tutorial');
  await skip.click();
  await expect(panel(page)).toHaveCount(0);
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  expect(await stored(page)).toBe(FIRST_STEPS_DONE);
  const tick = (await snapshot(page)).tick;
  await expect.poll(async () => (await snapshot(page)).tick).toBeGreaterThan(tick);
  expect((await snapshot(page)).speed).toBe(1);
  await page.reload();
  await waitForGame(page);
  await expect(panel(page)).toHaveCount(0);

  await page.getByTestId('open-controls').click();
  await expect(page.getByTestId('controls-dialog')).toBeVisible();
  await page.getByTestId('controls-first-steps').click();
  await expect(page.getByTestId('controls-dialog')).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
  await expectDone(page, ['clock']);
  expect(await stored(page)).toBeNull();
  expect(errors).toEqual([]);
});

test('a grown city is left alone; the next new city shows the checklist', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, '?load=fixture:demo-64&speed=0&autosave=0');
  const s = await snapshot(page);
  expect(s.firstSteps).toEqual({ road: true, homes: true, jobs: true, power: true, water: true, clock: false });
  await expect(page.getByTestId('hud-population')).not.toHaveText('0');
  await expect(panel(page)).toHaveCount(0);

  await page.getByTestId('open-new-city').click();
  await page.getByTestId('new-city-create').click();
  await expect(page.getByTestId('new-city-dialog')).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
  await expectDone(page, []);
  expect(await stored(page)).toBeNull();
  expect(errors).toEqual([]);
});
