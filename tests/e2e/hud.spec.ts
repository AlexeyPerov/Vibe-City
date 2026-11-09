import { expect, test, type Locator, type Page } from '@playwright/test';

// Svelte HUD (T13): numbers from the real snapshot, toolbar and speed buttons, budget with tax
// sliders, info panel, notifications, new city, rename, keyboard isolation and the layout at the
// target resolutions. Paused game (speed=0): commands apply at once.

test.use({ viewport: { width: 1280, height: 800 } });

async function boot(page: Page, errors: string[], query = '?seed=7&speed=0'): Promise<void> {
  page.on('console', (msg) => {
    // Errors, and Svelte's runtime warnings (WebGL driver performance notes from SwiftShader are not ours).
    if (msg.type() === 'error' || (msg.type() === 'warning' && /svelte/i.test(msg.text()))) {
      errors.push(`console ${msg.type()}: ${msg.text()}`);
    }
  });
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  await page.goto(`/${query}`);
  await page.waitForFunction(() => (window.__city?.perf().drawCalls ?? 0) > 0, undefined, { timeout: 30_000 });
}

const snapshot = (page: Page) => page.evaluate(() => window.__city!.getSnapshot());

async function clickTile(page: Page, x: number, y: number): Promise<void> {
  const p = await page.evaluate(([tx, ty]) => window.__city!.tileToScreen(tx!, ty!), [x, y]);
  await page.mouse.click(p.x, p.y);
}

test('top bar, toolbar and speed buttons show and drive the real game', async ({ page }) => {
  const errors: string[] = [];
  await boot(page, errors);
  await expect(page.getByTestId('hud-date')).toHaveText('Jan 1, 2000');
  await expect(page.getByTestId('hud-funds')).toHaveText('$20,000');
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
  await page.getByTestId('tool-place-power').hover();
  await expect(page.locator('#tool-tip-place-power')).toBeVisible();
  await expect(page.locator('#tool-tip-place-power')).toContainText('$5,000 + $300/month');

  // A command from a tool shows in the top bar right away.
  await page.evaluate(() => window.__city!.dispatch({ type: 'zone', rect: { x: 2, y: 2, w: 2, h: 2 }, zone: 'R' }));
  await expect(page.getByTestId('hud-funds')).toHaveText('$19,980');

  // Speed buttons.
  await page.getByTestId('speed-3').click();
  expect((await snapshot(page)).speed).toBe(3);
  await expect(page.getByTestId('speed-3')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await snapshot(page)).tick, { timeout: 10_000 }).toBeGreaterThan(30);
  await page.getByTestId('speed-0').click();
  expect((await snapshot(page)).speed).toBe(0);
  const { tick, dateLabel } = await snapshot(page);
  await expect(page.getByTestId('hud-date')).toHaveText(dateLabel);
  await page.waitForTimeout(300);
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
  const errors: string[] = [];
  await boot(page, errors);
  // A small town so that taxes earn something.
  await page.evaluate(() => {
    const c = window.__city!;
    for (let i = 0; i < 6; i++) c.debugSpawn({ kind: 'R', x: 2 + i, y: 2, level: 2 });
  });
  await page.getByTestId('tool-road').click();
  await page.getByTestId('open-budget').click();
  const panel = page.getByTestId('budget-panel');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('The first monthly report arrives');

  await page.getByTestId('tax-R').fill('15');
  await expect(page.getByTestId('tax-rate-R')).toHaveText('15%');
  expect((await snapshot(page)).taxRates.R).toBe(15);
  await expect(panel).toContainText('Demand -42');

  // Keys inside the dialog stay there: arrows move the focused slider, letters select no tool.
  await page.getByTestId('tax-I').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('x');
  const s = await snapshot(page);
  expect(s.taxRates.I).toBe(9);
  expect(s.tool).toBe('road');

  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  expect((await snapshot(page)).tool).toBe('road');

  await page.evaluate(() => window.__city!.step(30));
  const after = await snapshot(page);
  expect(after.lastMonth!.population).toBe(120);
  expect(after.lastMonth!.income.R).toBe(Math.round((120 * 8 * 15) / 100)); // $8 per resident at 100%
  expect(after.effectiveTaxRates.R).toBeGreaterThan(7);
  await page.getByTestId('open-budget').click();
  await expect(page.getByTestId('budget-report')).toContainText('$144');
  await expect(page.getByTestId('spark-population')).toBeVisible();
  await page.screenshot({ path: 'test-results/shots/hud-budget.png' });
  await page.getByTestId('budget-panel').getByRole('button', { name: 'Close' }).click();
  await expect(page.getByTestId('budget-panel')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('info panel shows the inspected tile; notifications toast, focus the camera and fill the log', async ({ page }) => {
  const errors: string[] = [];
  await boot(page, errors);
  await page.evaluate(() => {
    const c = window.__city!;
    c.dispatch({ type: 'zone', rect: { x: 20, y: 2, w: 4, h: 4 }, zone: 'I' }); // far from any road
    c.debugSpawn({ kind: 'C', x: 30, y: 30, level: 3 });
  });

  await clickTile(page, 30, 30);
  const info = page.getByTestId('info-panel');
  await expect(info).toBeVisible();
  await expect(page.getByTestId('info-title')).toHaveText('Tile 30, 30');
  await expect(info).toContainText('Commercial building');
  await expect(info).toContainText('Stage 3');
  await expect(page.getByTestId('info-capacity')).toHaveText('22');
  await clickTile(page, 21, 3);
  await expect(page.getByTestId('info-title')).toHaveText('Tile 21, 3');
  await expect(page.getByTestId('info-access')).toHaveText('No');
  await page.keyboard.press('Escape');
  await expect(info).toHaveCount(0);

  await page.evaluate(() => window.__city!.step(30));
  const toast = page.getByTestId('toast').filter({ hasText: 'Zones without roads' });
  await expect(toast).toBeVisible();
  await expect(toast).toContainText('16 zoned tiles');
  const { notifications } = await snapshot(page);
  expect(notifications.map((n) => n.key)).toContain('no_access');
  await expect(page.getByTestId('unread')).toHaveText(String(notifications.length));
  await expect(page.getByTestId('toast')).toHaveCount(Math.min(3, notifications.length));
  await toast.locator('.toast-main').click();
  const view = await page.evaluate(() => window.__city!.view());
  expect(view.target).toEqual({ x: 20.5, y: 2.5 });
  expect(view.zoom).toBeLessThanOrEqual(28.001);

  await page.getByTestId('open-log').click();
  await expect(page.getByTestId('notification-entry')).toHaveCount(notifications.length);
  await expect(page.getByTestId('unread')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('notification-log')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('new city dialog and renaming in the top bar', async ({ page }) => {
  const errors: string[] = [];
  await boot(page, errors);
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
  expect(s).toMatchObject({ name: 'Lakeside', seed: 4242, mapSize: 32, tick: 0, funds: 20_000, notifications: [] });
  await expect(page.getByTestId('city-name')).toHaveText('Lakeside');
  await expect.poll(() => page.evaluate(() => window.__city!.perf().chunksPending)).toBe(0);
  expect(errors).toEqual([]);
});

async function box(locator: Locator) {
  const b = await locator.boundingBox();
  if (!b) throw new Error('not visible');
  return b;
}

const overlap = (a: { x: number; y: number; width: number; height: number }, b: typeof a): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

for (const size of [
  { width: 1920, height: 1080 },
  { width: 1366, height: 768 },
]) {
  test(`layout at ${size.width}×${size.height}: panels keep off the map centre and each other`, async ({ page }) => {
    const errors: string[] = [];
    await page.setViewportSize(size);
    await boot(page, errors);
    await page.evaluate(() => {
      const c = window.__city!;
      c.dispatch({ type: 'zone', rect: { x: 20, y: 2, w: 4, h: 4 }, zone: 'I' });
      c.step(30);
    });
    await clickTile(page, 21, 3);
    await expect(page.getByTestId('info-panel')).toBeVisible();
    await expect(page.getByTestId('toast').first()).toBeVisible();

    const cards = page.locator('.top .hud-panel');
    const panels = [
      await box(cards.nth(0)),
      await box(cards.nth(1)),
      await box(page.getByTestId('toolbar')),
      await box(page.getByTestId('demand-bars')),
      await box(page.getByTestId('info-panel')),
      await box(page.getByTestId('toasts')),
    ];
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
    await page.screenshot({ path: `test-results/shots/hud-${size.width}x${size.height}.png` });
    expect(errors).toEqual([]);
  });
}
