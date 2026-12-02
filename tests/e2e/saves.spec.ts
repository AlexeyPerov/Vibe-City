import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page, type Route } from '@playwright/test';
import { SAVE_VERSION } from '../../src/persistence/format.ts';
import { saveMetaOf } from '../../src/persistence/slots.ts';
import { advance, collectConsoleErrors, dragTiles, gotoGame, hash, highwayFrame, selectTool, snapshot, waitForGame } from './helpers.ts';

// Saves (T14): Save / Load dialog with dev files, `?load=` and fixtures, export and import, autosave on
// reload, IndexedDB in a real browser. The e2e dev server keeps its saves in test-results/e2e-saves
// (playwright.config.ts), never in the developer's ./saves/.

const SAVES_DIR = resolve('test-results/e2e-saves');
/** What the game says of a save of an older version (`outdated_format`): no migrations (P3-D02). */
const OUTDATED = 'Saved by an older version; this build cannot read it';

/**
 * The text of a save file of an older format version: a fixture with its `version` set back. The files of
 * proto-2 (v2) and of the first prototype (v1) are gone; the version decides, the rest is not read.
 */
function oldSave(version: number): string {
  const file = JSON.parse(readFileSync(resolve('fixtures/saves/e2e-start.json'), 'utf8')) as { version: number };
  expect(version).toBeLessThan(SAVE_VERSION);
  file.version = version;
  return JSON.stringify(file);
}

test.use({ viewport: { width: 1280, height: 800 } });

async function boot(page: Page, query: string): Promise<string[]> {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, query);
  return errors;
}

const ready = waitForGame;

/**
 * Saves of this page only: the test answers /__saves itself, because parallel tests share the e2e saves
 * folder with its `autosave` and previous-city slots (the server side is covered by the first test).
 * Fixtures still come from the dev server. `files`: slot → JSON text; `puts`: the slots written, in order.
 * The list rows are the dev middleware's (`saveMetaOf`, with the city identity quick save looks at).
 */
async function pageSaves(page: Page, initial: Record<string, string> = {}): Promise<{ files: Map<string, string>; puts: string[] }> {
  const files = new Map(Object.entries(initial));
  const puts: string[] = [];
  await page.route('**/__saves/**', async (route: Route) => {
    const request = route.request();
    const name = new URL(request.url()).pathname.replace(/^\/__saves\/?/, '');
    if (name.startsWith('fixtures/')) {
      await route.continue();
    } else if (name === '') {
      const list = [...files].map(([slot, text]) => saveMetaOf(slot, JSON.parse(text)));
      await route.fulfill({ json: list });
    } else if (request.method() === 'PUT') {
      files.set(name, request.postData() ?? '');
      puts.push(name);
      await route.fulfill({ json: {} });
    } else if (request.method() === 'DELETE') {
      await route.fulfill(files.delete(name) ? { json: {} } : { status: 404, json: { error: 'not_found' } });
    } else if (files.has(name)) {
      await route.fulfill({ body: files.get(name)!, contentType: 'application/json' });
    } else {
      await route.fulfill({ status: 404, json: { error: 'not_found' } });
    }
  });
  return { files, puts };
}

/** The tab goes to the background (or closes): what the browser tells the page. */
async function hideTab(page: Page): Promise<void> {
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

/** A street from the highway, by mouse: the city is built in. */
async function buildStreet(page: Page): Promise<void> {
  const at = await highwayFrame(page);
  await selectTool(page, 'road');
  await dragTiles(page, at(10, 1), at(10, 6));
  await page.keyboard.press('Escape');
}

/** A small town: a street across the highway, homes and shops along it, a wind turbine; then `ticks` days of growth. */
async function buildTown(page: Page, ticks: number): Promise<void> {
  await page.evaluate((days) => {
    const c = window.__city!;
    const n = c.getSnapshot().mapSize;
    // The highway runs along a whole row or column (road = 2); `at(along, across)` hides which.
    let row = -1;
    let col = -1;
    for (let i = 0; i < n; i++) {
      if (c.getTile(0, i)!.road === 2 && c.getTile(n - 1, i)!.road === 2) row = i;
      if (c.getTile(i, 0)!.road === 2 && c.getTile(i, n - 1)!.road === 2) col = i;
    }
    const line = row >= 0 ? row : col;
    const at = (a: number, b: number) => (row >= 0 ? { x: a, y: b } : { x: b, y: a });
    const rect = (a: number, b: number, w: number, h: number) =>
      row >= 0 ? { x: a, y: b, w, h } : { x: b, y: a, w: h, h: w };
    c.dispatch({ type: 'setCityName', name: 'E2E Saveton' });
    c.dispatch({ type: 'buildRoad', path: Array.from({ length: 13 }, (_, k) => at(6, line - 6 + k)) });
    c.dispatch({ type: 'zone', rect: rect(7, line - 6, 3, 6), zone: 'R' });
    c.dispatch({ type: 'zone', rect: rect(7, line + 1, 3, 6), zone: 'C' });
    // Nothing is built without power (P3-08): a wind turbine by the highway — clean air, enough for stage 1 — within
    // 4 tiles of the shops, so their zone carries its power (P4-01: power goes by zones, not along the highway).
    c.dispatch({ type: 'placeBuilding', kind: 'wind_turbine', ...at(12, line + 1) });
    c.step(days);
  }, ticks);
}


test('Save as writes a dev file, ?load= restores it bit for bit, Delete removes it', async ({ page }) => {
  const errors = await boot(page, '?seed=31&speed=0');
  await buildTown(page, 375);
  const before = await snapshot(page);
  const expected = await hash(page);
  expect(before.population).toBeGreaterThan(0);

  const slot = `e2e-${test.info().workerIndex}-${Date.now().toString(36)}`;
  await page.getByTestId('open-save-load').click();
  await expect(page.getByTestId('storage-mode')).toContainText('Files');
  await page.getByTestId('save-name').fill(slot);
  await page.getByTestId('save-submit').click();
  await expect(page.getByTestId('save-status')).toHaveText(`Saved as “${slot}”`);
  await expect(page.getByTestId(`save-row-${slot}`)).toContainText('E2E Saveton');
  await expect(page.getByTestId(`save-row-${slot}`)).toContainText(`${before.population.toLocaleString('en-US')} residents`);
  const file = resolve(SAVES_DIR, `${slot}.json`);
  expect(existsSync(file)).toBe(true);
  expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ format: 'city-builder-save', version: SAVE_VERSION, name: 'E2E Saveton' });

  // Same name again: the button asks before overwriting.
  await page.getByTestId('save-submit').click();
  await expect(page.getByTestId('save-submit')).toHaveText('Overwrite?');
  await page.keyboard.press('Escape');

  await page.goto(`/?load=${slot}&speed=0`);
  await ready(page);
  expect(await hash(page)).toBe(expected);
  await expect(page.getByTestId('city-name')).toHaveText('E2E Saveton');
  await expect(page.getByTestId('hud-date')).toHaveText(before.dateLabel);
  await expect(page.getByTestId('hud-funds')).toHaveText(`$${before.funds.toLocaleString('en-US')}`);

  // Load from the dialog while the game runs: the saved city comes back.
  await page.getByTestId('speed-3').click();
  await expect.poll(async () => (await snapshot(page)).tick).toBeGreaterThan(before.tick + 30);
  await page.getByTestId('speed-0').click();
  await page.getByTestId('open-save-load').click();
  await page.getByTestId(`save-load-${slot}`).click();
  await expect(page.getByTestId('save-load-dialog')).toHaveCount(0);
  expect(await hash(page)).toBe(expected);
  await expect(page.getByTestId('hud-date')).toHaveText(before.dateLabel);

  await page.getByTestId('open-save-load').click();
  await page.getByTestId(`save-delete-${slot}`).click();
  await page.getByTestId(`save-delete-confirm-${slot}`).click();
  await expect(page.getByTestId('save-status')).toHaveText(`Deleted “${slot}”`);
  await expect(page.getByTestId(`save-row-${slot}`)).toHaveCount(0);
  expect(existsSync(file)).toBe(false);
  expect(errors).toEqual([]);
});

test('export downloads a .citysave.json, import brings the city back, a wrong file is refused', async ({ page }) => {
  const errors = await boot(page, '?seed=32&speed=0');
  await buildTown(page, 200);
  const expected = await hash(page);

  await page.getByTestId('open-save-load').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-save').click()]);
  expect(download.suggestedFilename()).toBe('e2e-saveton-2000-07-21.citysave.json');
  const path = test.info().outputPath(download.suggestedFilename());
  await download.saveAs(path);
  await page.keyboard.press('Escape');

  await page.getByTestId('open-new-city').click();
  await page.getByTestId('new-city-create').click();
  await expect(page.getByTestId('new-city-dialog')).toHaveCount(0); // the built town is kept first (P2-D57)
  expect(await hash(page)).not.toBe(expected);

  await page.getByTestId('open-save-load').click();
  await page.getByTestId('import-file').setInputFiles(path);
  await expect(page.getByTestId('save-load-dialog')).toHaveCount(0);
  expect(await hash(page)).toBe(expected);
  await expect(page.getByTestId('city-name')).toHaveText('E2E Saveton');

  await page.getByTestId('open-save-load').click();
  await page.getByTestId('import-file').setInputFiles({ name: 'other.json', mimeType: 'application/json', buffer: Buffer.from('{"a":1}') });
  await expect(page.getByTestId('save-status')).toHaveText('This is not a Vibe City save');
  const future = JSON.parse(readFileSync(path, 'utf8')) as { version: number };
  future.version = SAVE_VERSION + 1;
  await page.getByTestId('import-file').setInputFiles({ name: 'future.citysave.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(future)) });
  await expect(page.getByTestId('save-status')).toContainText('newer version');
  expect(await hash(page)).toBe(expected);
  expect(errors).toEqual([]);
});

test('an old save file (v1, v2) is refused on import with the reason; the city in play stays, nothing is written (P3-D02)', async ({ page }) => {
  const saves = await pageSaves(page);
  const errors = await boot(page, '?seed=34&speed=0');
  await buildStreet(page); // a played city: a replacing import would keep it first
  const expected = await hash(page);

  await page.getByTestId('open-save-load').click();
  for (const version of [1, 2]) {
    const name = `old-v${version}.citysave.json`;
    await page.getByTestId('import-file').setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(oldSave(version)) });
    const status = page.getByTestId('save-status');
    await expect(status, name).toContainText(OUTDATED);
    await expect(status, name).toContainText(`version ${version}, this build reads ${SAVE_VERSION}`);
    await expect(page.getByTestId('save-load-dialog')).toBeVisible(); // the dialog stays open on the reason
    expect(await hash(page), name).toBe(expected);
  }
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('city-name')).toHaveText('New City');
  expect(await hash(page)).toBe(expected);
  expect(saves.puts).toEqual([]); // nothing kept as a previous city: the file was refused first
  expect(errors).toEqual([]);
});

test('old saves in the list are marked outdated: no Load button, only delete; an old autosave at start opens the dialog with the reason (P3-D02)', async ({ page }) => {
  const saves = await pageSaves(page, { autosave: oldSave(2), 'old-town': oldSave(1) });
  const errors = await boot(page, '?speed=0'); // a plain page load continues the autosave: it cannot be read
  const dialog = page.getByTestId('save-load-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('save-status')).toContainText(`Could not load “autosave” at start, a new city began instead. ${OUTDATED}.`);
  expect((await snapshot(page)).tick).toBe(0); // a new city instead

  for (const slot of ['autosave', 'old-town']) {
    const row = page.getByTestId(`save-row-${slot}`);
    await expect(row, slot).toContainText('Starter Town');
    await expect(page.getByTestId(`save-outdated-${slot}`)).toHaveText(OUTDATED);
    await expect(page.getByTestId(`save-load-${slot}`)).toHaveCount(0);
    await expect(page.getByTestId(`save-delete-${slot}`)).toBeVisible();
  }
  await page.getByTestId('save-delete-old-town').click();
  await page.getByTestId('save-delete-confirm-old-town').click();
  await expect(page.getByTestId('save-status')).toHaveText('Deleted “old-town”');
  await expect(page.getByTestId('save-row-old-town')).toHaveCount(0);
  expect(saves.files.has('old-town')).toBe(false);
  await expect(page.getByTestId('save-outdated-autosave')).toBeVisible();
  expect(errors).toEqual([]);
});

test('a reload continues from the autosave: every 12 game months and when the tab is hidden', async ({ page }) => {
  const { files } = await pageSaves(page);
  const errors = await boot(page, '?seed=33&speed=0');
  await buildTown(page, 13 * 30 + 5); // twelve months pass: the autosave is written
  await expect.poll(() => files.has('autosave')).toBe(true);
  const yearly = await hash(page);

  await page.goto('/?speed=0'); // a plain page load continues the autosave
  await ready(page);
  expect(await hash(page)).toBe(yearly);
  expect((await snapshot(page)).name).toBe('E2E Saveton');

  // Play a little, then leave the tab: the newest state is written right away.
  await page.evaluate(() => window.__city!.step(10));
  const latest = await hash(page);
  expect(latest).not.toBe(yearly);
  await hideTab(page);
  await expect.poll(() => JSON.parse(files.get('autosave') ?? '{}').summary?.tick).toBe(13 * 30 + 15);
  await page.reload();
  await ready(page);
  expect(await hash(page)).toBe(latest);

  // ?seed= asks for a new city: the autosave is not loaded.
  await page.goto('/?seed=34&speed=0');
  await ready(page);
  expect((await snapshot(page)).seed).toBe(34);
  expect(errors).toEqual([]);
});

test('New City keeps a played city as a previous city; it loads back bit for bit and swaps places with the city in play (P2-D57)', async ({ page }) => {
  const saves = await pageSaves(page);
  const errors = await boot(page, '?load=fixture:e2e-start&speed=0');
  const first = await advance(page, 90); // a few months played since the fixture
  const firstHash = await hash(page);

  await page.getByTestId('open-new-city').click();
  await expect(page.getByTestId('new-city-note')).toHaveText(`The current city, “${first.name}”, is kept in Save / Load as a previous city.`);
  await page.getByTestId('new-city-name').fill('Second Town');
  await page.getByTestId('new-city-create').click();
  await expect(page.getByTestId('new-city-dialog')).toHaveCount(0);
  await expect(page.getByTestId('city-name')).toHaveText('Second Town');
  expect(saves.puts).toEqual(['previous-1']);

  await page.getByTestId('open-save-load').click();
  const row = page.getByTestId('save-row-previous-1');
  await expect(row).toContainText('Previous city');
  await expect(row).toContainText(first.name);
  await expect(row).toContainText(`${first.population.toLocaleString('en-US')} residents`);
  await expect(page.getByTestId('replace-note')).toHaveText('Loading or importing replaces the current city; it has no unsaved progress.');
  await page.keyboard.press('Escape');

  // The new city built in, the previous one loaded: the new city takes its slot, nothing else is written.
  await buildStreet(page);
  await advance(page, 30);
  const secondHash = await hash(page);
  await page.getByTestId('open-save-load').click();
  await expect(page.getByTestId('replace-note')).toHaveText(
    'Loading or importing replaces the current city and keeps “Second Town” in this list as a previous city.',
  );
  await page.getByTestId('save-load-previous-1').click();
  await expect(page.getByTestId('save-load-dialog')).toHaveCount(0);
  expect(await hash(page)).toBe(firstHash);
  await expect(page.getByTestId('city-name')).toHaveText(first.name);
  expect(saves.puts).toEqual(['previous-1', 'previous-1', 'autosave']); // its slot taken: autosaved at once

  await page.getByTestId('open-save-load').click();
  await expect(page.getByTestId('save-row-previous-1')).toContainText('Second Town');
  await expect(page.getByTestId('save-row-previous-2')).toHaveCount(0);
  await page.getByTestId('save-load-previous-1').click();
  await expect(page.getByTestId('save-load-dialog')).toHaveCount(0);
  expect(await hash(page)).toBe(secondHash);
  expect(errors).toEqual([]);
});

test('a ?seed= page moves the old autosave to a previous city once its new city is played; ?autosave=0 writes nothing (P2-D57)', async ({ page }) => {
  const errors = await boot(page, '?load=fixture:e2e-start&speed=0&autosave=0');
  const autosaved = await snapshot(page);
  const autosavedHash = await hash(page);
  const fixture = readFileSync(resolve('fixtures/saves/e2e-start.json'), 'utf8');
  const saves = await pageSaves(page, { autosave: fixture });

  await page.goto('/?seed=44&speed=0'); // a new city instead of the autosave
  await ready(page);
  expect((await snapshot(page)).seed).toBe(44);
  expect(saves.puts).toEqual([]); // not played: nothing moves
  await buildStreet(page);
  await expect.poll(() => saves.puts).toEqual(['previous-1']);
  expect(JSON.parse(saves.files.get('previous-1')!)).toEqual(JSON.parse(fixture)); // as it was
  await hideTab(page);
  await expect.poll(() => saves.puts).toEqual(['previous-1', 'autosave']);
  const seeded = await hash(page);

  await page.goto('/?speed=0'); // a plain load continues the autosave: now the seed-44 city
  await ready(page);
  expect(await hash(page)).toBe(seeded);
  await page.getByTestId('open-save-load').click();
  await expect(page.getByTestId('save-row-previous-1')).toContainText(autosaved.name);
  await page.getByTestId('save-load-previous-1').click();
  await expect(page.getByTestId('save-load-dialog')).toHaveCount(0);
  expect(await hash(page)).toBe(autosavedHash);

  // Autosave off: the dialog says the city is not kept, and nothing is written.
  await page.goto('/?seed=45&speed=0&autosave=0');
  await ready(page);
  await buildStreet(page);
  const written = saves.puts.length;
  await page.getByTestId('open-new-city').click();
  await expect(page.getByTestId('new-city-note')).toHaveText(
    'The current city will be replaced. Autosave is off in this tab, so it is not kept: save it first in Save / Load.',
  );
  await page.getByTestId('new-city-create').click();
  await expect(page.getByTestId('new-city-dialog')).toHaveCount(0);
  expect(saves.puts).toHaveLength(written);
  expect(errors).toEqual([]);
});

/**
 * Records whether the page took the last Ctrl/⌘+S from the browser ("Save page as"): a window listener in
 * the capture phase added after the game's own reads `defaultPrevented` — before a modal dialog or the
 * Budget panel stops the key on its way up.
 */
async function watchSaveKey(page: Page): Promise<() => Promise<boolean | null>> {
  await page.evaluate(() => {
    const w = window as unknown as { __saveKey: boolean | null };
    w.__saveKey = null;
    window.addEventListener('keydown', (e) => {
      if (e.key.toLowerCase() === 's' && (e.ctrlKey || e.metaKey)) w.__saveKey = e.defaultPrevented;
    }, { capture: true });
  });
  return () =>
    page.evaluate(() => {
      const w = window as unknown as { __saveKey: boolean | null };
      const seen = w.__saveKey;
      w.__saveKey = null;
      return seen;
    });
}

const QUICK_KEY = /(Ctrl\+S|⌘S)/;

test('Ctrl+S quick-saves the city without a dialog or a pause; it is listed and loads back bit for bit (P2-D62)', async ({ page }) => {
  const saves = await pageSaves(page);
  const errors = await boot(page, '?load=fixture:e2e-start&speed=0');
  const prevented = await watchSaveKey(page);
  const note = page.getByTestId('quick-save-note');
  expect(await page.getByTestId('open-save-load').getAttribute('data-tip')).toMatch(new RegExp(`Quick save: ${QUICK_KEY.source}`));
  await buildStreet(page);
  const city = await snapshot(page);
  const saved = await hash(page);

  // A fixture has no save of its own: the slot is named after the city. The browser's dialog never opens.
  await page.keyboard.press('Control+s');
  await expect(note).toHaveText(`Saved “${city.name}” as starter-town`);
  expect(await prevented()).toBe(true);
  await expect(page.getByTestId('save-load-dialog')).toHaveCount(0);
  expect(saves.puts).toEqual(['starter-town']);
  await expect(note).toHaveCount(0); // it goes by itself

  // Played on, then loaded back from Save / Load: the quick-saved city, bit for bit. The field offers its slot.
  await advance(page, 30);
  await page.getByTestId('open-save-load').click();
  const row = page.getByTestId('save-row-starter-town');
  await expect(row).toContainText(city.name);
  await expect(row).toContainText(`${city.population.toLocaleString('en-US')} residents`);
  await expect(page.getByTestId('save-name')).toHaveValue('starter-town');
  await expect(page.getByTestId('save-name-hint')).toHaveText(new RegExp(`^Saves as “starter-town” · ${QUICK_KEY.source} quick-saves here$`));
  await page.getByTestId('save-load-starter-town').click();
  await expect(page.getByTestId('save-load-dialog')).toHaveCount(0);
  expect(await hash(page)).toBe(saved);
  expect(saves.puts).toEqual(['starter-town', 'previous-1']); // the 30 played days were kept first (P2-D57)

  // Loaded from it, the city writes over its own slot; the clock runs on at 3x while it saves.
  await page.getByTestId('speed-3').click();
  const before = (await snapshot(page)).tick;
  await page.keyboard.press('Control+s');
  await expect(note).toHaveText(`Saved “${city.name}” as starter-town`);
  expect(await prevented()).toBe(true);
  expect(saves.puts).toEqual(['starter-town', 'previous-1', 'starter-town']);
  const running = await snapshot(page);
  expect(running.speed).toBe(3);
  await expect.poll(async () => (await snapshot(page)).tick).toBeGreaterThan(before);
  await page.getByTestId('speed-0').click();

  // With the keys in the Budget panel (not a modal window) it saves too.
  await page.getByTestId('open-budget').click();
  await expect(page.getByTestId('budget-panel')).toBeFocused();
  await page.keyboard.press('Control+s');
  await expect(note).toHaveText(`Saved “${city.name}” as starter-town`);
  expect(await prevented()).toBe(true);
  await expect.poll(() => saves.puts.length).toBe(4);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('budget-panel')).toHaveCount(0);

  // Over a modal window or in a text field, the key is not the game's: nothing is written.
  await page.keyboard.press('F1');
  await expect(page.getByTestId('controls-dialog')).toContainText(new RegExp(`${QUICK_KEY.source}\\s*Quick save`));
  await page.keyboard.press('Control+s');
  expect(await prevented()).toBe(false);
  await page.keyboard.press('Escape');
  await page.getByTestId('city-name').click();
  await page.getByTestId('city-name-input').press('Control+s');
  expect(await prevented()).toBe(false);
  await page.getByTestId('city-name-input').press('Escape');
  expect(saves.puts).toHaveLength(4);
  expect(errors).toEqual([]);
});

test('a failed quick save says why and keeps the city in play; Save / Load is one click away (P2-D62)', async ({ page }) => {
  const saves = await pageSaves(page, { 'fire-town': readFileSync(resolve('fixtures/saves/e2e-start.json'), 'utf8') });
  let full = true;
  // Registered after pageSaves, so asked first: the dev server's disk is full while `full` holds.
  await page.route('**/__saves/**', async (route: Route) => {
    if (full && route.request().method() === 'PUT') await route.fulfill({ status: 500, json: { error: 'storage', message: 'ENOSPC: no space left on device' } });
    else await route.fallback();
  });
  const errors = await boot(page, '?load=fixture:e2e-fire&speed=0');
  const city = await advance(page, 10);
  const expected = await hash(page);

  await page.keyboard.press('Control+s');
  const note = page.getByTestId('quick-save-note');
  await expect(note).toHaveAttribute('data-tone', 'bad');
  await expect(note).toContainText(`Could not save “${city.name}”`);
  await expect(note).toContainText('The storage is not available.');
  await expect(note).toContainText('ENOSPC: no space left on device');
  await expect(note).toContainText('The city is still in play');
  expect(await hash(page)).toBe(expected);
  expect(saves.puts).toEqual([]);
  // "Fire Town" has a save named after it that holds another city: it is not that one's slot.
  full = false;
  await page.getByTestId('quick-save-dismiss').click();
  await expect(note).toHaveCount(0);
  await page.keyboard.press('Control+s');
  await expect(note).toHaveText(`Saved “${city.name}” as fire-town-2`);
  expect(saves.puts).toEqual(['fire-town-2']);
  expect(JSON.parse(saves.files.get('fire-town')!).name).toBe('Starter Town');

  // The failure's button opens Save / Load, where the city can be exported or saved under another name.
  full = true;
  await page.keyboard.press('Control+s');
  await expect(note).toHaveAttribute('data-tone', 'bad');
  await page.getByTestId('quick-save-open').click();
  await expect(page.getByTestId('save-load-dialog')).toBeVisible();
  await expect(note).toHaveCount(0);
  await expect(page.getByTestId('save-name')).toHaveValue('fire-town-2');
  expect(errors.filter((e) => !/status of 500/.test(e))).toEqual([]);
});

test('?load=fixture: loads a committed fixture; a missing save opens the dialog with the reason', async ({ page }) => {
  const errors = await boot(page, '?load=fixture:e2e-town-32&speed=0');
  const s = await snapshot(page);
  expect(s).toMatchObject({ name: 'Fixture Falls', mapSize: 32, tick: 400 });
  expect(s.population).toBeGreaterThan(100);
  await page.evaluate(() => window.__city!.step(30)); // the fixture plays on
  expect((await snapshot(page)).tick).toBe(430);
  await expect(page.getByTestId('save-load-dialog')).toHaveCount(0);

  await page.goto('/?load=no-such-save&speed=0');
  await ready(page);
  await expect(page.getByTestId('save-load-dialog')).toBeVisible();
  await expect(page.getByTestId('save-status')).toContainText('Could not load “no-such-save”');
  expect((await snapshot(page)).tick).toBe(0); // a new city instead
  expect(errors).toEqual([]);
});

test('IndexedDB store (the static build) saves, lists, loads and deletes in a real browser', async ({ page }) => {
  const errors = await boot(page, '?seed=35&speed=0');
  const result = await page.evaluate(async () => {
    const { IndexedDbStore } = await import('/src/persistence/indexeddb-store.ts' as string);
    const { serialize, deserialize } = await import('/src/persistence/format.ts' as string);
    const { hashState } = await import('/src/core/hash.ts' as string);
    const dbName = `city-builder-e2e-${Math.random().toString(36).slice(2)}`;
    const store = new IndexedDbStore({ dbName });
    const state = window.__cityDev!.session.state;
    const out: Record<string, unknown> = { empty: await store.list() };
    await store.save('one', serialize(state, '2026-11-09T12:00:00.000Z'));
    await store.save('two', serialize(state, '2026-11-09T12:00:01.000Z'));
    out.names = (await store.list()).map((m: { name: string }) => m.name).sort();
    out.same = hashState(deserialize(await store.load('one'))) === hashState(state);
    await store.remove('one');
    out.after = (await store.list()).map((m: { name: string }) => m.name);
    out.missing = await store.load('one').then(() => 'loaded', (e: { code?: string }) => e.code);
    await store.close();
    await new Promise((done) => {
      const req = indexedDB.deleteDatabase(dbName);
      req.onsuccess = req.onerror = req.onblocked = done;
    });
    return out;
  });
  expect(result).toEqual({ empty: [], names: ['one', 'two'], same: true, after: ['two'], missing: 'not_found' });
  expect(errors).toEqual([]);
});
