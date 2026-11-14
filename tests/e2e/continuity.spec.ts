import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { advance, collectConsoleErrors, gotoGame, hash, isStaticBuild, notificationsOf, snapshot, waitForGame } from './helpers.ts';

// Continuity of a city across files (P2-14), on the dev server (JSON files) and on the static build
// (`preview` project: IndexedDB): a first-prototype (golden v1) city imports with the visible 24-month
// transition, which a save and a reload never extend and which ends on its date; a v2 file exported
// and imported again goes on exactly like the city that never left. Save / Load and import through the
// dialog; the debug API reads state and steps time. Paused games.

test.use({ viewport: { width: 1280, height: 800 } });

/** The immutable v1 demo city of the first prototype (fixtures/saves/legacy/README.md). */
const GOLDEN_V1 = resolve('fixtures/saves/legacy/golden-v1.json');
const sim = (page: Page) => page.evaluate(() => window.__city!.getSim());

async function saveAs(page: Page, slot: string): Promise<void> {
  await page.getByTestId('open-save-load').click();
  await expect(page.getByTestId('storage-mode')).toContainText(isStaticBuild() ? 'Browser storage' : 'Files');
  await page.getByTestId('save-name').fill(slot);
  await page.getByTestId('save-submit').click();
  await expect(page.getByTestId('save-status')).toHaveText(`Saved as “${slot}”`);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('save-load-dialog')).toHaveCount(0);
}

async function loadSlot(page: Page, slot: string): Promise<void> {
  await page.getByTestId('open-save-load').click();
  await page.getByTestId(`save-load-${slot}`).click();
  await expect(page.getByTestId('save-load-dialog')).toHaveCount(0);
}

async function deleteSlot(page: Page, slot: string): Promise<void> {
  await page.getByTestId('open-save-load').click();
  await page.getByTestId(`save-delete-${slot}`).click();
  await page.getByTestId(`save-delete-confirm-${slot}`).click();
  await expect(page.getByTestId(`save-row-${slot}`)).toHaveCount(0);
  await page.keyboard.press('Escape');
}

test('golden v1: the transition shows in the top bar, counts down, survives a save and reload unextended, and ends on its date', async ({ page }) => {
  // 24 game months of a 64×64 city with 777 buildings, a save, a reload and the dialogs: more than the
  // default minute on software WebGL under a full run.
  test.slow();
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { seed: 12, size: 32, speed: 0, autosave: 0 });
  await page.getByTestId('open-save-load').click();
  await page.getByTestId('import-file').setInputFiles(GOLDEN_V1);
  await expect(page.getByTestId('save-load-dialog')).toHaveCount(0);
  await expect(page.getByTestId('city-name')).toHaveText('Demo City');
  expect(await snapshot(page)).toMatchObject({ mapSize: 64, tick: 3240 });
  const adaptation = { startTick: 3240, endTick: 3960 }; // 24 months from the start of its month
  expect(await sim(page)).toMatchObject({ adaptation, adaptationMonthsLeft: 24, firesAllowed: false });

  // The top bar: months left, and on hover the end date, the share of the new rules and no fires.
  const chip = page.getByTestId('hud-adaptation');
  await expect(chip).toHaveText('24 mo');
  await expect(chip).toHaveAccessibleName('Transition to the new rules: 24 months left');
  await expect(chip).toHaveAttribute('data-tip', /Until Jan 2011 \(24 months\).* at 0% of full strength.*no local fires until then/);
  // The city summary lists it too (city-wide, no action).
  await page.getByTestId('open-issues').click();
  await expect(page.getByTestId('issue').and(page.locator('[data-code="adaptation"]'))).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('city-issues')).toHaveCount(0);

  // Three months on: the count and the share move, the end date does not.
  await advance(page, 90);
  await expect(chip).toHaveText('21 mo');
  const share = Math.round((await sim(page)).adaptationScale * 100);
  expect(share).toBeGreaterThan(0);
  await expect(chip).toHaveAttribute('data-tip', new RegExp(`Until Jan 2011 \\(21 months\\).* at ${share}% of full strength`));

  // Saved (as v2), the page reloaded into another city, the save loaded: the same transition, not a new one.
  const slot = `transition-${test.info().workerIndex}-${Date.now().toString(36)}`;
  const expected = await hash(page);
  await saveAs(page, slot);
  await page.reload(); // ?seed=12: a fresh city
  await waitForGame(page);
  await expect(page.getByTestId('hud-adaptation')).toHaveCount(0);
  await loadSlot(page, slot);
  expect(await hash(page)).toBe(expected);
  expect(await sim(page)).toMatchObject({ adaptation, adaptationMonthsLeft: 21, firesAllowed: false });
  await expect(chip).toHaveText('21 mo');
  await expect(chip).toHaveAttribute('data-tip', /Until Jan 2011 \(21 months\)/);

  // To its end: one warning a month before, then the chip goes and fires are possible.
  await advance(page, 20 * 30);
  await expect(chip).toHaveText('1 mo');
  expect(await notificationsOf(page, 'adaptation_ending')).toHaveLength(1);
  await advance(page, 30);
  expect((await snapshot(page)).tick).toBe(adaptation.endTick);
  await expect(chip).toHaveCount(0);
  expect(await notificationsOf(page, 'adaptation_ended')).toHaveLength(1);
  expect(await sim(page)).toMatchObject({ adaptation, adaptationMonthsLeft: 0, adaptationScale: 1, firesAllowed: true });
  await page.getByTestId('open-log').click();
  await expect(page.getByTestId('notification-entry').filter({ hasText: 'Transition ends next month' })).toHaveCount(1);
  await page.keyboard.press('Escape');

  await deleteSlot(page, slot);
  expect(errors).toEqual([]);
});

test('a v2 file exported and imported goes on exactly like the city that never left (save/load does not change what comes next)', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { load: 'fixture:demo-64', speed: 0, autosave: 0 });
  const start = await snapshot(page);
  const saved = await hash(page);

  await page.getByTestId('open-save-load').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-save').click()]);
  const path = test.info().outputPath(download.suggestedFilename());
  await download.saveAs(path);
  await page.keyboard.press('Escape');

  // The uninterrupted city: two months on.
  await advance(page, 60);
  const later = await hash(page);
  expect(later).not.toBe(saved);

  // The exported file brings the city back as it was, with no transition (it is a v2 file) …
  await page.getByTestId('open-save-load').click();
  await page.getByTestId('import-file').setInputFiles(path);
  await expect(page.getByTestId('save-load-dialog')).toHaveCount(0);
  expect(await hash(page)).toBe(saved);
  await expect(page.getByTestId('hud-date')).toHaveText(start.dateLabel);
  await expect(page.getByTestId('hud-funds')).toHaveText(`$${start.funds.toLocaleString('en-US')}`);
  await expect(page.getByTestId('hud-adaptation')).toHaveCount(0);
  // … and the same two months give the same city, bit for bit.
  await advance(page, 60);
  expect(await hash(page)).toBe(later);
  expect(errors).toEqual([]);
});
