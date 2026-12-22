import { expect, test, type Page } from '@playwright/test';
import { clickTile as clickAt, collectConsoleErrors, gotoGame, mapCoverage, NEW_PLAYER, snapshot } from './helpers.ts';

// Svelte HUD (T13): numbers from the real snapshot, toolbar and speed buttons, budget with tax
// sliders, info panel, notifications, new city, rename, keyboard isolation and the layout at the
// target resolutions. Paused game (speed=0): commands apply at once.

test.use({ viewport: { width: 1280, height: 800 } });

async function boot(page: Page, query = '?seed=7&speed=0'): Promise<string[]> {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, query);
  return errors;
}

const clickTile = (page: Page, x: number, y: number) => clickAt(page, { x, y });

test('top bar, toolbar and speed buttons show and drive the real game', async ({ page }) => {
  const errors = await boot(page);
  await expect(page.getByTestId('hud-date')).toHaveText('Jan 1, 2000');
  await expect(page.getByTestId('hud-funds')).toHaveText('$100,000');
  await expect(page.getByTestId('hud-population')).toHaveText('0');
  await expect(page.getByTestId('city-name')).toHaveText('New City');

  // Toolbar: a click selects the tool; a hotkey moves the highlight.
  await page.getByTestId('tool-road').click();
  expect((await snapshot(page)).tool).toBe('road');
  await expect(page.getByTestId('tool-road')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('tool-road')).toHaveAccessibleName('Road (R)');
  await page.keyboard.press('3'); // the button did not keep the focus: hotkeys still reach the game
  await expect(page.getByTestId('tool-zone-i')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('tool-road')).toHaveAttribute('aria-pressed', 'false');
  // A family button (P3-13): its tip names the kinds and their price range.
  await page.getByTestId('tool-family-power').hover();
  await expect(page.locator('#tool-tip-power')).toBeVisible();
  await expect(page.locator('#tool-tip-power')).toContainText('$500–$17,000, plus upkeep');
  await expect(page.locator('#tool-tip-power')).toContainText('Wind turbine, gas power plant, coal power plant or oil power plant');

  // A command from a tool shows in the top bar right away.
  await page.evaluate(() => window.__city!.dispatch({ type: 'zone', rect: { x: 2, y: 2, w: 2, h: 2 }, zone: 'R' }));
  await expect(page.getByTestId('hud-funds')).toHaveText('$99,960');

  // Speed buttons.
  await page.getByTestId('speed-3').click();
  expect((await snapshot(page)).speed).toBe(3);
  await expect(page.getByTestId('speed-3')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await snapshot(page)).tick).toBeGreaterThan(30);
  await page.getByTestId('speed-0').click();
  expect((await snapshot(page)).speed).toBe(0);
  const { tick, dateLabel } = await snapshot(page);
  await expect(page.getByTestId('hud-date')).toHaveText(dateLabel);
  // Paused: frames go on (10 of them, however long they take), the clock stays.
  const frames = await page.evaluate(() => window.__city!.perf().frames);
  await expect.poll(() => page.evaluate(() => window.__city!.perf().frames)).toBeGreaterThan(frames + 10);
  expect((await snapshot(page)).tick).toBe(tick);
  await page.getByTestId('speed-0').click(); // resume at the last speed
  expect((await snapshot(page)).speed).toBe(3);
  await page.getByTestId('speed-0').click();

  // After the first month: the monthly balance next to the funds.
  await page.evaluate(() => window.__city!.step(60));
  const s = await snapshot(page);
  expect(s.monthNet).not.toBeNull();
  await expect(page.getByTestId('hud-funds')).toHaveText(`$${s.funds.toLocaleString('en-US')}`);
  await expect(page.getByTestId('hud-month-net')).toBeVisible();
  expect(errors).toEqual([]);
});

test('budget: the tax slider sets the rate, the next month earns at it, Esc closes without touching the game', async ({ page }) => {
  const errors = await boot(page);
  // A small town so that taxes earn something.
  await page.evaluate(() => {
    const c = window.__city!;
    for (let i = 0; i < 6; i++) c.debugSpawn({ kind: 'R', x: 2 + i, y: 2, stage: 2 });
  });
  await page.getByTestId('tool-road').click();
  await page.getByTestId('open-budget').click();
  const panel = page.getByTestId('budget-panel');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('The first monthly report arrives');

  await page.getByTestId('tax-R').fill('15');
  await expect(page.getByTestId('tax-rate-R')).toHaveText('15%');
  expect((await snapshot(page)).taxRates.R).toBe(15);
  await expect(panel).toContainText('Demand -104%'); // −3.5 · (6 / 11)² of the balance (AP-03)

  // A focused slider keeps the keys that move it; the others are the game's (P3-D31): a letter picks its
  // tool and the panel stays.
  await page.getByTestId('tax-I').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('x');
  const s = await snapshot(page);
  expect(s.taxRates.I).toBe(11);
  expect(s.tool).toBe('bulldoze');
  await expect(panel).toBeVisible();

  // Esc closes the panel and only it.
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  expect((await snapshot(page)).tool).toBe('bulldoze');

  await page.evaluate(() => window.__city!.step(30));
  const after = await snapshot(page);
  // P5-02: six stage-2 houses of 7 residents (a 1×1 lot, AP-47) pay $4.75 a resident at 100 % (AP-01 × the stage's 0.95);
  // P5-03: as full as their lots are desirable (AP-55) — the residents who are there pay.
  const residents = after.lastMonth!.population;
  expect(residents).toBeGreaterThan(0);
  expect(residents).toBeLessThanOrEqual(42);
  const taxes = Math.round((residents * 4.75 * 15) / 100);
  expect(after.lastMonth!.income.R).toBe(taxes);
  expect(after.demandWhy.zones.R.demandRate).toBe(15);
  await page.getByTestId('open-budget').click();
  await expect(page.getByTestId('budget-report')).toContainText(`$${taxes}`);
  await page.getByTestId('budget-tab-history').click(); // the charts moved to the History tab (P2-10)
  await expect(page.getByTestId('spark-population')).toBeVisible();
  await page.screenshot({ path: 'test-results/shots/hud-budget.png' });
  await page.getByTestId('budget-panel').getByRole('button', { name: 'Close' }).click();
  await expect(page.getByTestId('budget-panel')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('info panel shows the inspected tile; notifications toast, focus the camera and fill the log', async ({ page }) => {
  const errors = await boot(page);
  await page.evaluate(() => {
    const c = window.__city!;
    c.dispatch({ type: 'zone', rect: { x: 20, y: 2, w: 4, h: 4 }, zone: 'I' }); // far from any road
    c.debugSpawn({ kind: 'C', x: 30, y: 30, stage: 3 });
  });

  await clickTile(page, 30, 30);
  const info = page.getByTestId('info-panel');
  await expect(info).toBeVisible();
  await expect(page.getByTestId('info-coords')).toHaveText('Tile 30, 30');
  await expect(page.getByTestId('info-title')).toHaveText('Commercial building');
  await expect(info).toContainText('Stage 3');
  await expect(page.getByTestId('info-capacity')).toHaveText('5'); // P5-02: a stage-3 shop on a 1×1 lot
  await clickTile(page, 21, 3);
  await expect(page.getByTestId('info-coords')).toHaveText('Tile 21, 3');
  await expect(page.getByTestId('info-title')).toHaveText('Industrial lot');
  await expect(page.getByTestId('info-access')).toHaveText('No');
  await page.keyboard.press('Escape');
  await expect(info).toHaveCount(0);

  await page.evaluate(() => window.__city!.step(30));
  const toast = page.getByTestId('toast').filter({ hasText: 'Zones without roads' });
  // A toast expires after 6 s of real time unless the pointer is over the stack: hover it at once (no
  // wait for the slide-in to settle), so the checks below cannot outlive it on a loaded machine
  // (SwiftShader frames take up to ~2 s there).
  await toast.hover({ force: true });
  await expect(toast).toContainText('16 zoned tiles');
  const { notifications } = await snapshot(page);
  expect(notifications.map((n) => n.key)).toContain('no_access');
  await expect(page.getByTestId('unread')).toHaveText(String(notifications.length));
  await expect(page.getByTestId('toast')).toHaveCount(Math.min(3, notifications.length));
  await toast.locator('.toast-main').click();
  const view = await page.evaluate(() => window.__city!.view());
  expect(view.target).toEqual({ x: 20.5, y: 2.5 });
  expect(view.zoom).toBeLessThanOrEqual(28.001);
  // Its fix button: the road tool with the road access map; the toast goes.
  await toast.getByTestId('toast-fix').click();
  await expect.poll(async () => (await snapshot(page)).tool).toBe('road');
  expect((await snapshot(page)).overlay).toBe('access');
  await expect(toast).toHaveCount(0);

  await page.getByTestId('open-log').click();
  await expect(page.getByTestId('notification-entry')).toHaveCount(notifications.length);
  await expect(page.getByTestId('unread')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('notification-log')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('New City and Save / Load stop the clock and give the speed back; the budget window does not (P2-D44)', async ({ page }) => {
  const errors = await boot(page);
  const tick = async () => (await snapshot(page)).tick;
  /** The clock stands while the frames go on (10 of them, however long they take). */
  const standsStill = async () => {
    const at = await tick();
    const frames = await page.evaluate(() => window.__city!.perf().frames);
    await expect.poll(() => page.evaluate(() => window.__city!.perf().frames)).toBeGreaterThan(frames + 10);
    expect(await tick()).toBe(at);
  };
  await page.getByTestId('speed-3').click();
  await expect.poll(tick).toBeGreaterThan(5);

  // New City, cancelled: paused behind the dialog, back at 3x after it.
  await page.getByTestId('open-new-city').click();
  const newCity = page.getByTestId('new-city-dialog');
  await expect(newCity).toBeVisible();
  expect((await snapshot(page)).speed).toBe(0);
  await standsStill();
  await newCity.getByRole('button', { name: 'Cancel' }).click();
  await expect(newCity).toHaveCount(0);
  expect((await snapshot(page)).speed).toBe(3);
  await expect(page.getByTestId('speed-3')).toHaveAttribute('aria-pressed', 'true');
  const before = await tick();
  await expect.poll(tick).toBeGreaterThan(before);

  // Save / Load, closed with Esc: the same.
  await page.getByTestId('open-save-load').click();
  await expect(page.getByTestId('save-load-dialog')).toBeVisible();
  expect((await snapshot(page)).speed).toBe(0);
  await standsStill();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('save-load-dialog')).toHaveCount(0);
  expect((await snapshot(page)).speed).toBe(3);

  // The budget panel is for watching funding work: the city runs on.
  await page.getByTestId('open-budget').click();
  await expect(page.getByTestId('budget-panel')).toBeVisible();
  expect((await snapshot(page)).speed).toBe(3);
  const open = await tick();
  await expect.poll(tick).toBeGreaterThan(open);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('budget-panel')).toHaveCount(0);

  // A new city made from the dialog runs at the speed the old one had.
  await page.getByTestId('open-new-city').click();
  await page.getByTestId('new-city-create').click();
  await expect(newCity).toHaveCount(0);
  expect((await snapshot(page)).speed).toBe(3);
  await page.getByTestId('speed-0').click();
  expect(errors).toEqual([]);
});

test('new city dialog and renaming in the top bar', async ({ page }) => {
  const errors = await boot(page);
  await page.getByTestId('city-name').click();
  await page.getByTestId('city-name-input').fill('Riverside');
  await page.keyboard.press('r'); // typing into a field is not a hotkey
  expect((await snapshot(page)).tool).toBe('inspect');
  await page.getByTestId('city-name-input').fill('Riverside');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('city-name')).toHaveText('Riverside');
  expect((await snapshot(page)).name).toBe('Riverside');

  await page.getByTestId('open-new-city').click();
  const dialog = page.getByTestId('new-city-dialog');
  await expect(dialog).toBeVisible();
  const seed = page.getByTestId('new-city-seed');
  const first = await seed.inputValue();
  expect(Number(first)).toBeGreaterThan(0);
  await page.getByTestId('new-city-reroll').click();
  await seed.fill('12x');
  await expect(page.getByTestId('new-city-create')).toBeDisabled();
  await seed.fill('4242');
  await page.getByTestId('new-city-name').fill('Lakeside');
  await dialog.locator('label', { has: page.getByTestId('new-city-size-32') }).click();
  await page.getByTestId('new-city-create').click();
  await expect(dialog).toHaveCount(0);
  const s = await snapshot(page);
  expect(s).toMatchObject({ name: 'Lakeside', seed: 4242, mapSize: 32, tick: 0, funds: 100_000, notifications: [] });
  await expect(page.getByTestId('city-name')).toHaveText('Lakeside');
  await expect.poll(() => page.evaluate(() => window.__city!.perf().chunksPending)).toBe(0);
  expect(errors).toEqual([]);
});

const overlap = (a: { x: number; y: number; width: number; height: number }, b: typeof a): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

// A new player's browser: the first steps checklist (P2-D49) heads the right column, above the toasts.
test.describe('layout', () => {
  test.use({ storageState: NEW_PLAYER });

  for (const size of [
    { width: 1920, height: 1080, free: 0.8 },
    { width: 1366, height: 768, free: 0.68 },
  ]) {
    test(`layout at ${size.width}×${size.height}: panels (the first steps too) keep off the map centre and each other`, async ({ page }) => {
      await page.setViewportSize(size);
      const errors = await boot(page);
      await page.evaluate(() => window.__city!.dispatch({ type: 'zone', rect: { x: 20, y: 2, w: 4, h: 4 }, zone: 'I' }));
      await clickTile(page, 21, 3);
      await expect(page.getByTestId('info-panel')).toBeVisible();
      // The toast comes last. It expires after 6 s of real time, and under load a SwiftShader frame takes
      // up to ~2 s (aiming at a tile, or Playwright's "stable" check, alone can outlive it): every panel is
      // measured at once, in the page, as soon as a toast is there. The stack's own box is not shifted by
      // the toast's slide-in animation.
      await page.evaluate(() => window.__city!.step(30));
      const measured = await page.waitForFunction(() => {
        if (!document.querySelector('[data-testid="toast"]')) return null;
        const rect = (el: Element | null | undefined, what: string) => {
          if (!el) throw new Error(`${what} is not on screen`);
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, height: r.height };
        };
        const byId = (id: string) => rect(document.querySelector(`[data-testid="${id}"]`), id);
        const cards = document.querySelectorAll('.top .hud-panel');
        return [rect(cards[0], 'top card 1'), rect(cards[1], 'top card 2'), ...['toolbar', 'demand-bars', 'info-panel', 'toasts', 'first-steps'].map(byId)];
      });
      const panels = (await measured.jsonValue())!; // resolves once the function returns a value
      expect(panels[5]!.height, 'the toast stack').toBeGreaterThan(0);
      for (let i = 0; i < panels.length; i++) {
        for (let j = i + 1; j < panels.length; j++) expect(overlap(panels[i]!, panels[j]!), `panels ${i} and ${j}`).toBe(false);
      }
      // The middle of the screen and of the map (the whole map is in view at start) stays clear.
      const centre = { x: size.width * 0.3, y: size.height * 0.3, width: size.width * 0.4, height: size.height * 0.4 };
      const mapCentre = await page.evaluate(() => window.__city!.tileToScreen(32, 32));
      for (const p of panels) {
        expect(overlap(p, centre)).toBe(false);
        expect(overlap(p, { ...mapCentre, width: 1, height: 1 })).toBe(false);
      }
      // Most of the window is the map, the toast and the checklist included (UX review Medium 7).
      expect((await mapCoverage(page)).free).toBeGreaterThanOrEqual(size.free);
      await page.screenshot({ path: `test-results/shots/hud-${size.width}x${size.height}.png` });
      expect(errors).toEqual([]);
    });
  }
});

