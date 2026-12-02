import { expect, test, type Page } from '@playwright/test';
import {
  advance,
  clickTile,
  collectConsoleErrors,
  dragTiles,
  funds,
  gotoGame,
  highwayFrame,
  mapCoverage,
  selectFamilyTool,
  selectTool,
  snapshot,
  tileInfo,
} from './helpers.ts';

// Undo (DECISIONS P2-D52), like a player: build with the mouse, undo with the HUD button left of the
// toolbar and with Ctrl+Z; the building or road is gone and the money is back. An action the world no
// longer matches is refused with its reason, and the month's end closes the undo. The debug API only
// aims (`highwayFrame`), steps time and reads state. Paused (speed=0): commands apply at once.

test.use({ viewport: { width: 1280, height: 800 } });

const undoButton = (page: Page) => page.getByTestId('undo');
const flash = (page: Page) => page.getByTestId('undo-flash');

test('a stray coal power plant and a road: the Undo button and Ctrl+Z take them back with the money', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { seed: 7, speed: 0, autosave: 0 });
  const at = await highwayFrame(page);
  const start = await funds(page);
  await expect(undoButton(page)).toHaveCount(0);

  // The plant (4×4, $10,000), then a second one by a stray click next to it: the tool stays active.
  await selectTool(page, 'place-coal_plant');
  const first = at(20, 1);
  const second = at(20, 5);
  await clickTile(page, first);
  await expect.poll(() => funds(page)).toBe(start - 10_000);
  await expect(undoButton(page)).toBeVisible();
  await expect(undoButton(page)).toContainText('+$10,000');
  await clickTile(page, second);
  await expect.poll(() => funds(page)).toBe(start - 20_000);
  expect((await tileInfo(page, second)).buildingInfo?.kind).toBe('coal_plant');
  const tip = await undoButton(page).getAttribute('data-tip');
  expect(tip).toContain(`Undo the coal power plant at ${second.x}, ${second.y}`);
  expect(tip).toContain('Refunds $10,000');
  expect(tip).toContain('Then 1 earlier action');
  expect((await snapshot(page)).undo).toMatchObject({ action: { type: 'building', at: second }, refund: 10_000, blocked: null });

  // The HUD button undoes the stray one: gone, its price back.
  await undoButton(page).click();
  await expect.poll(() => funds(page)).toBe(start - 10_000);
  expect((await tileInfo(page, second)).building).toBe(0);
  await expect(flash(page)).toHaveText(/Undone: coal power plant\s*\+\$10,000/);
  expect((await tileInfo(page, first)).buildingInfo?.kind).toBe('coal_plant');

  // Ctrl+Z the first: nothing left to undo, the button goes.
  await page.keyboard.press('Control+z');
  await expect.poll(() => funds(page)).toBe(start);
  expect((await tileInfo(page, first)).building).toBe(0);
  await expect(undoButton(page)).toHaveCount(0);
  await expect(flash(page)).toHaveText(/Undone: coal power plant\s*\+\$10,000/);

  // A road from the highway by drag; Ctrl+Z takes it back.
  await selectTool(page, 'road');
  await dragTiles(page, at(30, 0), at(30, 8));
  await expect.poll(() => funds(page)).toBe(start - 80);
  await expect(undoButton(page)).toContainText('+$80');
  await page.keyboard.press('Control+z');
  await expect.poll(() => funds(page)).toBe(start);
  for (let k = 1; k <= 8; k++) expect((await tileInfo(page, at(30, k))).road).toBe(0);
  // Nothing left: a press says so.
  await page.keyboard.press('Control+z');
  await expect(flash(page)).toHaveText('Nothing to undo');
  expect((await snapshot(page)).funds).toBe(start);

  // The key is in the Controls window.
  await page.keyboard.press('F1');
  await expect(page.getByTestId('controls-dialog')).toContainText(/(Ctrl\+Z|⌘Z)\s*Undo the last build action/);
  expect(errors).toEqual([]);
});

test('once a building appears on the zoned lots the undo is refused with the reason; the month end closes it', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { seed: 7, speed: 0, autosave: 0 });
  const at = await highwayFrame(page);
  // Nothing is built without power (P3-08): a wind turbine across the highway, within 4 tiles of the zone (P4-01:
  // power goes by buildings and zones, not along roads) and with clean air.
  await selectFamilyTool(page, 'power', 'place-wind_turbine');
  await clickTile(page, at(22, -2));
  expect((await tileInfo(page, at(22, -2))).buildingInfo).toMatchObject({ kind: 'wind_turbine', state: 'active' });
  await selectTool(page, 'road');
  await dragTiles(page, at(20, 0), at(20, 10));
  await selectTool(page, 'zone-r');
  await dragTiles(page, at(18, 1), at(19, 10));
  const zoned = await funds(page);
  await expect(undoButton(page)).toHaveAttribute('data-blocked', 'false');
  expect((await snapshot(page)).undo).toMatchObject({ action: { type: 'zone', zone: 'R', tiles: 20 }, more: 2 });

  // Builders come (time steps through the debug API): the zoning cannot be undone any more.
  let tick = 0;
  while ((await snapshot(page)).undo?.blocked !== 'undo_built') {
    expect(tick, 'a lot is built on before the month ends').toBeLessThan(29);
    tick = (await advance(page, 1)).tick;
  }
  await expect(undoButton(page)).toHaveAttribute('data-blocked', 'true');
  await expect(undoButton(page)).toContainText("can't");
  expect(await undoButton(page).getAttribute('data-tip')).toContain(
    "Can't undo the residential zoning (20 tiles, low) at",
  );
  await undoButton(page).click();
  await expect(flash(page)).toHaveText(/Can't undo\s*built on since/);
  expect(await funds(page)).toBe(zoned);
  expect((await tileInfo(page, at(18, 1))).zone).toBe(1);

  // The month closes: nothing of it can be undone, the button goes.
  await advance(page, 30 - tick);
  await expect(undoButton(page)).toHaveCount(0);
  expect((await snapshot(page)).undo).toBeNull();
  expect(errors).toEqual([]);
});

test('layout at 1024×640: the Undo button and its note keep off the toolbar and the left column', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 640 });
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { seed: 7, speed: 0, autosave: 0 });
  const at = await highwayFrame(page);
  await selectTool(page, 'zone-r');
  await dragTiles(page, at(18, 1), at(19, 3));
  await dragTiles(page, at(22, 1), at(23, 3));
  await expect.poll(async () => (await snapshot(page)).undo?.more).toBe(1);
  // One undone: its note shows above the button, which offers the other one.
  await page.keyboard.press('Control+z');
  await expect(flash(page)).toBeVisible();
  await expect(undoButton(page)).toBeVisible();
  const boxes = await page.evaluate(() =>
    ['undo', 'undo-flash', 'toolbar', 'zone-density', 'demand-bars', 'overlay-toggle'].map((id) => {
      const r = document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect();
      return { id, x: r.x, y: r.y, width: r.width, height: r.height };
    }),
  );
  const overlap = (a: (typeof boxes)[number], b: (typeof boxes)[number]) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  for (const a of boxes.slice(0, 2)) {
    expect(a.x, `${a.id} is on screen`).toBeGreaterThanOrEqual(0);
    for (const b of boxes.slice(2)) expect(overlap(a, b), `${a.id} and ${b.id}`).toBe(false);
  }
  expect(overlap(boxes[0]!, boxes[1]!), 'the note stands above the button').toBe(false);
  // The compact HUD (UX review Medium 7): the centre and most of the window stay the map.
  const c = await mapCoverage(page);
  expect(c.centre).toBe(true);
  expect(c.free).toBeGreaterThanOrEqual(0.72);
  expect(errors).toEqual([]);
});
