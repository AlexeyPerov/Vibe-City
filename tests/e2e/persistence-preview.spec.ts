import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { SAVE_VERSION } from '../../src/persistence/format.ts';
import {
  advance,
  clickTile,
  collectConsoleErrors,
  dragTiles,
  gotoGame,
  hash,
  highwayFrame,
  selectFamilyTool,
  selectTool,
  snapshot,
  tileInfo,
  waitForGame,
} from './helpers.ts';

// The static build (`preview` project: `npm run build` + `npm run preview` on port 4299, D-24): saves go
// to IndexedDB of the browser and outlive a reload. Each test has a fresh browser context, so a fresh
// database. `?debug=1` (added by gotoGame) turns the debug API on in the build.

test.use({ viewport: { width: 1280, height: 800 } });

test('static build: no debug API without ?debug=1; a save in IndexedDB survives a reload and loads back bit for bit', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await page.goto('/?seed=11&size=32&speed=0&autosave=0');
  await expect(page).toHaveTitle('Vibe City');
  await expect(page.locator('canvas#game')).toBeVisible();
  await expect(page.getByTestId('hud-funds')).toHaveText('$100,000');
  expect(await page.evaluate(() => typeof window.__city)).toBe('undefined');

  await gotoGame(page, { seed: 11, size: 32, speed: 0, autosave: 0 });
  const at = await highwayFrame(page);
  // Nothing is built without power (P3-08): a coal plant across the highway, beyond its smoke from the zones.
  await selectTool(page, 'place-coal_plant');
  await clickTile(page, at(26, -4));
  expect((await tileInfo(page, at(26, -4))).buildingInfo).toMatchObject({ kind: 'coal_plant', state: 'active' });
  await selectTool(page, 'road');
  await dragTiles(page, at(10, 0), at(10, 6));
  await selectTool(page, 'zone-r');
  await dragTiles(page, at(8, 1), at(9, 6));
  await selectTool(page, 'zone-c');
  await dragTiles(page, at(11, 1), at(12, 6));
  // A power line from the plant to the zones (P4-01: power goes by lines, buildings and zones, not along roads).
  await selectFamilyTool(page, 'power', 'power-line');
  await dragTiles(page, at(25, -2), at(16, -2));
  await page.keyboard.press('Escape');
  const city = await advance(page, 200);
  expect(city.population).toBeGreaterThan(0);
  const expected = await hash(page);

  await page.getByTestId('open-save-load').click();
  await expect(page.getByTestId('storage-mode')).toContainText('Browser storage');
  await page.getByTestId('save-name').fill('preview-city');
  await page.getByTestId('save-submit').click();
  await expect(page.getByTestId('save-status')).toHaveText('Saved as “preview-city”');
  await page.keyboard.press('Escape');

  await page.reload(); // ?seed=11: a fresh city; the save waits in IndexedDB
  await waitForGame(page);
  expect(await hash(page)).not.toBe(expected);
  await page.getByTestId('open-save-load').click();
  const row = page.getByTestId('save-row-preview-city');
  await expect(row).toContainText(`${city.population.toLocaleString('en-US')} residents`);
  await page.getByTestId('save-load-preview-city').click();
  await expect(page.getByTestId('save-load-dialog')).toHaveCount(0);
  expect(await hash(page)).toBe(expected);
  await expect(page.getByTestId('hud-date')).toHaveText(city.dateLabel);
  expect(errors).toEqual([]);
});

test('static build: leaving the tab autosaves to IndexedDB, a plain reload continues that city', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { seed: 12, size: 32, speed: 0 });
  await page.getByTestId('city-name').click();
  await page.getByTestId('city-name-input').fill('Tab Town');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('city-name')).toHaveText('Tab Town');
  await advance(page, 45);
  const expected = await hash(page);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect
    .poll(async () => page.evaluate(async () => (await window.__city!.listSaves()).find((m) => m.name === 'autosave')?.summary?.tick))
    .toBe(45);

  await gotoGame(page, { speed: 0 }); // no ?seed / ?size / ?load: the autosave (paused, so it stays put)
  expect(await hash(page)).toBe(expected);
  expect((await snapshot(page)).name).toBe('Tab Town');
  expect(errors).toEqual([]);
});

test('static build: an old save file (v1, v2) is refused on import with the reason; the city in play stays (P3-D02)', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { seed: 12, size: 32, speed: 0, autosave: 0 });
  const at = await highwayFrame(page);
  await selectTool(page, 'road');
  await dragTiles(page, at(10, 0), at(10, 6));
  await page.keyboard.press('Escape');
  const expected = await hash(page);
  // A fixture with its format version set back: the v1 and v2 files of the earlier prototypes are gone.
  const fixture = JSON.parse(readFileSync(resolve('fixtures/saves/e2e-start.json'), 'utf8')) as { version: number };

  await page.getByTestId('open-save-load').click();
  await expect(page.getByTestId('storage-mode')).toContainText('Browser storage');
  for (const version of [1, 2]) {
    const name = `old-v${version}.citysave.json`;
    const buffer = Buffer.from(JSON.stringify({ ...fixture, version }));
    await page.getByTestId('import-file').setInputFiles({ name, mimeType: 'application/json', buffer });
    await expect(page.getByTestId('save-status'), name).toContainText('Saved by an older version; this build cannot read it');
    await expect(page.getByTestId('save-status'), name).toContainText(`version ${version}, this build reads ${SAVE_VERSION}`);
    expect(await hash(page), name).toBe(expected);
  }
  await expect(page.getByTestId('save-load-dialog')).toContainText('No saves yet.'); // nothing was written to IndexedDB
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('save-load-dialog')).toHaveCount(0);
  expect(await hash(page)).toBe(expected);
  expect(errors).toEqual([]);
});

test('static build: New City keeps the played city as a previous city in IndexedDB; it loads back bit for bit (P2-D57)', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { load: 'fixture:e2e-start', speed: 0 }); // autosave on, as players have it
  const city = await advance(page, 60);
  const expected = await hash(page);
  await page.getByTestId('open-new-city').click();
  await expect(page.getByTestId('new-city-note')).toHaveText(`The current city, “${city.name}”, is kept in Save / Load as a previous city.`);
  await page.getByTestId('new-city-create').click();
  await expect(page.getByTestId('new-city-dialog')).toHaveCount(0);
  expect(await hash(page)).not.toBe(expected);

  await gotoGame(page, { seed: 13, size: 32, speed: 0, autosave: 0 }); // another page: the copy waits in IndexedDB
  await page.getByTestId('open-save-load').click();
  await expect(page.getByTestId('storage-mode')).toContainText('Browser storage');
  const row = page.getByTestId('save-row-previous-1');
  await expect(row).toContainText('Previous city');
  await expect(row).toContainText(city.name);
  await expect(row).toContainText(`${city.population.toLocaleString('en-US')} residents`);
  await page.getByTestId('save-load-previous-1').click();
  await expect(page.getByTestId('save-load-dialog')).toHaveCount(0);
  expect(await hash(page)).toBe(expected);
  await expect(page.getByTestId('hud-date')).toHaveText(city.dateLabel);
  expect(errors).toEqual([]);
});

test('static build: Ctrl+S quick-saves to IndexedDB with autosave off, no dialog; another page loads it back bit for bit (P2-D62)', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { load: 'fixture:e2e-start', speed: 0, autosave: 0 }); // quick save is the player's act: it writes
  const at = await highwayFrame(page);
  await selectTool(page, 'road');
  await dragTiles(page, at(10, 0), at(10, 6));
  await page.keyboard.press('Escape');
  const city = await advance(page, 20);
  const expected = await hash(page);
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId('quick-save-note')).toHaveText(`Saved “${city.name}” as starter-town`);
  await expect(page.getByTestId('save-load-dialog')).toHaveCount(0);

  await gotoGame(page, { seed: 14, size: 32, speed: 0, autosave: 0 }); // another page: the save waits in IndexedDB
  await page.getByTestId('open-save-load').click();
  const row = page.getByTestId('save-row-starter-town');
  await expect(row).toContainText(city.name);
  await expect(row).toContainText(`${city.population.toLocaleString('en-US')} residents`);
  await page.getByTestId('save-load-starter-town').click();
  await expect(page.getByTestId('save-load-dialog')).toHaveCount(0);
  expect(await hash(page)).toBe(expected);
  await expect(page.getByTestId('hud-date')).toHaveText(city.dateLabel);
  expect(errors).toEqual([]);
});
