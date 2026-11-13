import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page, type Route } from '@playwright/test';
import { collectConsoleErrors, gotoGame, hash, snapshot, waitForGame } from './helpers.ts';

// Saves (T14): Save / Load dialog with dev files, `?load=` and fixtures, export and import, autosave on
// reload, IndexedDB in a real browser. The e2e dev server keeps its saves in test-results/e2e-saves
// (playwright.config.ts), never in the developer's ./saves/.

const SAVES_DIR = resolve('test-results/e2e-saves');
/** An immutable first-prototype save (fixtures/saves/legacy/README.md), imported as a file. */
const GOLDEN_V1_MIDMONTH = resolve('fixtures/saves/legacy/golden-v1-midmonth.json');

test.use({ viewport: { width: 1280, height: 800 } });

async function boot(page: Page, query: string): Promise<string[]> {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, query);
  return errors;
}

const ready = waitForGame;

/** A small town: a street across the highway, homes and shops along it; then `ticks` days of growth. */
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
  expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ format: 'city-builder-save', version: 2, name: 'E2E Saveton' });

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
  expect(await hash(page)).not.toBe(expected);

  await page.getByTestId('open-save-load').click();
  await page.getByTestId('import-file').setInputFiles(path);
  await expect(page.getByTestId('save-load-dialog')).toHaveCount(0);
  expect(await hash(page)).toBe(expected);
  await expect(page.getByTestId('city-name')).toHaveText('E2E Saveton');

  await page.getByTestId('open-save-load').click();
  await page.getByTestId('import-file').setInputFiles({ name: 'other.json', mimeType: 'application/json', buffer: Buffer.from('{"a":1}') });
  await expect(page.getByTestId('save-status')).toHaveText('This is not a City Builder save');
  const future = JSON.parse(readFileSync(path, 'utf8')) as { version: number };
  future.version = 3;
  await page.getByTestId('import-file').setInputFiles({ name: 'future.citysave.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(future)) });
  await expect(page.getByTestId('save-status')).toContainText('newer version');
  expect(await hash(page)).toBe(expected);
  expect(errors).toEqual([]);
});

test('a first-prototype (v1) file imports as a v2 city with the 24-month adaptation; its export is v2 and keeps it (P2-07)', async ({ page }) => {
  const errors = await boot(page, '?seed=34&speed=0');
  await page.getByTestId('open-save-load').click();
  await page.getByTestId('import-file').setInputFiles(GOLDEN_V1_MIDMONTH);
  await expect(page.getByTestId('save-load-dialog')).toHaveCount(0);
  await expect(page.getByTestId('city-name')).toHaveText('Fixture Falls');
  expect(await snapshot(page)).toMatchObject({ mapSize: 32, tick: 400 });
  const sim = await page.evaluate(() => window.__city!.getSim());
  expect(sim).toMatchObject({ adaptation: { startTick: 390, endTick: 1110 }, adaptationMonthsLeft: 24, firesAllowed: false });

  await page.getByTestId('open-save-load').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-save').click()]);
  const path = test.info().outputPath(download.suggestedFilename());
  await download.saveAs(path);
  expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ version: 2, state: { version: 2, tick: 400, adaptation: { startTick: 390, endTick: 1110 } } });
  expect(errors).toEqual([]);
});

test('a reload continues from the autosave: every 12 game months and when the tab is hidden', async ({ page }) => {
  // Parallel tests share the e2e saves folder and its `autosave` slot: this test keeps the slot to
  // itself by answering /__saves for its page (the server side is covered by the test above).
  const files = new Map<string, string>();
  await page.route('**/__saves/**', async (route: Route) => {
    const request = route.request();
    const name = new URL(request.url()).pathname.replace(/^\/__saves\/?/, '');
    if (name === '') {
      const list = [...files].map(([slot, text]) => {
        const file = JSON.parse(text) as { name: string; savedAt: string; version: number; summary: unknown };
        return { name: slot, city: file.name, savedAt: file.savedAt, version: file.version, summary: file.summary, bytes: null, broken: false };
      });
      await route.fulfill({ json: list });
    } else if (request.method() === 'PUT') {
      files.set(name, request.postData() ?? '');
      await route.fulfill({ json: {} });
    } else if (files.has(name)) {
      await route.fulfill({ body: files.get(name)!, contentType: 'application/json' });
    } else {
      await route.fulfill({ status: 404, json: { error: 'not_found' } });
    }
  });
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
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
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
