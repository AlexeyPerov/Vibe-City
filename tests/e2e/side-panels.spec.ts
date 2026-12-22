import { expect, test, type Page } from '@playwright/test';
import {
  advance,
  buildingsOfKind,
  clickTile,
  collectConsoleErrors,
  gotoGame,
  mapCoverage,
  NEW_PLAYER,
  pickMap,
  snapshot,
  view,
  waitForCameraIdle,
} from './helpers.ts';

// The Budget and Services side panels (DECISIONS P2-D54): docked at the right edge, not modal. The city
// stays visible and alive beside them — the clock, the open map, the camera, clicks on the map — and the
// HUD panels keep off them. Like a player: the mouse on the map and the HUD, keys; the debug API only
// aims, steps time and reads state.

const overlap = (a: { x: number; y: number; width: number; height: number }, b: typeof a): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** Whether the map (the canvas, not a panel) is what the mouse would hit at a point. */
const onMap = (page: Page, p: { x: number; y: number }): Promise<boolean> =>
  page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.id === 'game', [p.x, p.y]);

test.describe('at 1280×800', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('budget beside the running city: no backdrop, the open map follows a funding change, the camera moves, a click inspects', async ({ page }) => {
    test.slow(); // the clock runs, and SwiftShader draws every camera move on the CPU (~60 s under a full run)
    const errors = collectConsoleErrors(page);
    await gotoGame(page, '?load=fixture:demo-64&speed=0&autosave=0');
    await page.getByTestId('overlay-police').click(); // the player's police coverage map
    await expect(page.getByTestId('overlay-legend')).toHaveAttribute('data-mode', 'police');

    await page.getByTestId('open-budget').click();
    const panel = page.getByTestId('budget-panel');
    await expect(panel).toBeVisible();
    await expect(panel).toBeFocused(); // the keys go to the panel
    await expect(page.getByTestId('open-budget')).toHaveAttribute('aria-pressed', 'true');
    // Not a modal dialog: nothing dims the map, the panel keeps to the right edge, the centre is the map's.
    await expect(page.locator('dialog')).toHaveCount(0);
    const box = (await panel.boundingBox())!;
    expect(box.x).toBeGreaterThan(1280 * 0.65);
    expect(box.x + box.width).toBeLessThanOrEqual(1280);
    expect(await onMap(page, { x: 640, y: 400 })).toBe(true);
    expect(await onMap(page, await page.evaluate(() => window.__city!.tileToScreen(32, 32)))).toBe(true);
    // The legend (bottom left) and the panel share the screen.
    expect(overlap((await page.getByTestId('overlay-legend').boundingBox())!, box)).toBe(false);

    // The clock runs with the panel open; the speed buttons are in reach.
    await page.getByTestId('speed-1').click();
    const started = (await snapshot(page)).tick;
    await expect.poll(async () => (await snapshot(page)).tick).toBeGreaterThan(started);
    await expect(panel).toBeVisible();

    // Police funding to 0 with the slider: the stations stop, the panel says so, the open map is rebuilt.
    // Every police building counts: stations and kiosks (the P3-15 player builds both), all built in the fixture.
    let stations = 0;
    for (const kind of ['police_post', 'police_station', 'police_headquarters']) stations += (await buildingsOfKind(page, kind)).length;
    expect(stations).toBeGreaterThanOrEqual(2);
    const builds = (await view(page)).overlay.dataBuilds;
    await page.getByTestId('budget-tab-funding').click();
    await page.getByTestId('funding-police').fill('0');
    await expect.poll(async () => (await snapshot(page)).funding.police).toBe(0);
    await expect.poll(async () => (await snapshot(page)).services!.services.find((s) => s.service === 'police')!.statuses.unfunded).toBe(stations);
    await expect(page.getByTestId('funding-capacity-police')).toContainText(`0 of ${stations} buildings working`);
    await expect.poll(async () => (await view(page)).overlay.dataBuilds).toBeGreaterThan(builds);
    await expect(page.getByTestId('overlay-legend')).toHaveAttribute('data-mode', 'police');
    await page.getByTestId('speed-0').click();

    // The camera: the wheel over the map zooms; over the panel it scrolls the panel, not the map; RMB pans.
    // A point of the map in the lower left, clear of the toasts the month close may bring (top centre: the
    // regrown demo city of P3-09 has fires and alerts in this month), the legend and the panel.
    const grip = { x: 440, y: 600 };
    expect(await onMap(page, grip)).toBe(true);
    const start = await view(page);
    await page.mouse.move(grip.x, grip.y);
    await page.mouse.wheel(0, -400);
    await expect.poll(async () => (await view(page)).zoom).toBeLessThan(start.zoom * 0.85);
    await waitForCameraIdle(page);
    const zoomed = await view(page);
    await page.getByTestId('budget-tab-forecast').click(); // taller than the panel, no scroll box of its own
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 400);
    await expect.poll(() => page.evaluate(() => document.querySelector('[data-side-panel] .body')!.scrollTop)).toBeGreaterThan(0);
    expect((await view(page)).zoom).toBeCloseTo(zoomed.zoom, 6);
    await page.mouse.move(grip.x, grip.y);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(grip.x - 60, grip.y + 30, { steps: 4 });
    await page.mouse.move(grip.x - 120, grip.y + 60, { steps: 4 });
    await page.mouse.up({ button: 'right' });
    const panned = await view(page);
    expect(Math.hypot(panned.target.x - zoomed.target.x, panned.target.y - zoomed.target.y)).toBeGreaterThan(1);
    await expect(panel).toBeVisible();

    // A click on the map inspects: below 1600 px the column beside the panel would reach the screen centre,
    // so the info panel takes the bottom of the panel's column and the panel ends above it (UX review Medium 7).
    const station = await page.evaluate(() => {
      const c = window.__city!;
      const n = c.getSnapshot().mapSize;
      for (let i = 0; i < n * n; i++) if (c.getTile(i % n, Math.floor(i / n))!.buildingInfo?.kind === 'police_headquarters') return { x: i % n, y: Math.floor(i / n) };
      return null;
    });
    await page.evaluate(([x, y]) => window.__city!.setCamera({ x: x! + 0.5, y: y! + 0.5 }), [station!.x, station!.y]);
    await clickTile(page, station!);
    const info = page.getByTestId('info-panel');
    await expect(info).toBeVisible();
    await expect(info).toContainText('Police headquarters'); // P5-03's demo city: a headquarters, no station
    const infoBox = (await info.boundingBox())!;
    const shorter = (await panel.boundingBox())!;
    expect(infoBox.x).toBeCloseTo(box.x, 0);
    expect(infoBox.width).toBeCloseTo(box.width, 0);
    expect(shorter.y).toBeCloseTo(box.y, 0);
    expect(shorter.y + shorter.height).toBeLessThanOrEqual(infoBox.y);
    expect(await onMap(page, { x: 640, y: 400 }), 'the screen centre shows the map').toBe(true);

    // The keys follow the click: on the map they are the game's (X picks the bulldozer, the panel stays);
    // Esc closes the panel and only it, the next Esc drops the tool.
    await page.keyboard.press('x');
    expect((await snapshot(page)).tool).toBe('bulldoze');
    await expect(panel).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(page.getByTestId('open-budget')).toHaveAttribute('aria-pressed', 'false');
    expect((await snapshot(page)).tool).toBe('bulldoze');
    await page.keyboard.press('Escape');
    expect((await snapshot(page)).tool).toBe('inspect');
    expect(errors).toEqual([]);
  });

  test('services: Show map keeps the panel open, Funding opens the budget in its place, Build closes it; the top bar toggles; Esc order and focus', async ({ page }) => {
    test.slow(); // many steps and a month on demo-64 (~45 s under a full run)
    const errors = collectConsoleErrors(page);
    await gotoGame(page, '?load=fixture:demo-64&speed=0&autosave=0');
    const services = page.getByTestId('services-panel');
    const budget = page.getByTestId('budget-panel');

    await page.getByTestId('open-services').click();
    await expect(services).toBeVisible();
    await page.getByTestId('service-fire-map').click();
    await expect(page.getByTestId('overlay-legend')).toHaveAttribute('data-mode', 'fire');
    expect(await snapshot(page)).toMatchObject({ overlay: 'fire', overlayView: 'coverage' });
    await expect(services).toBeVisible(); // the card and the map side by side

    // Funding: the budget takes the dock, on its Funding tab.
    await page.getByTestId('service-fire-funding').click();
    await expect(services).toHaveCount(0);
    await expect(budget).toBeVisible();
    await expect(page.getByTestId('budget-tab-funding')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('open-budget')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('open-services')).toHaveAttribute('aria-pressed', 'false');

    // The top bar: Services swaps it back, a second press closes; Budget opens on Overview and closes too.
    await page.getByTestId('open-services').click();
    await expect(budget).toHaveCount(0);
    await expect(services).toBeVisible();
    await page.getByTestId('open-services').click();
    await expect(services).toHaveCount(0);
    await page.getByTestId('open-budget').click();
    await expect(page.getByTestId('budget-tab-overview')).toHaveAttribute('aria-selected', 'true');
    await page.getByTestId('open-budget').click();
    await expect(budget).toHaveCount(0);

    // Build: the tool with its map; the panel closes, placing wants the whole map.
    await page.getByTestId('open-services').click();
    await page.getByTestId('service-health-build').click();
    await expect(services).toHaveCount(0);
    expect(await snapshot(page)).toMatchObject({ tool: 'place-clinic', overlay: 'health' });
    await page.keyboard.press('Escape');

    // A fix opens the budget on its tab even while it is open on another one.
    await page.getByTestId('open-budget').click();
    await page.getByTestId('budget-tab-funding').click();
    await page.getByTestId('funding-police').fill('0');
    await expect(page.getByTestId('funding-level-police')).toHaveText('0%');
    await page.getByTestId('budget-tab-history').click();
    await advance(page, 30);
    await page.getByTestId('open-issues').click();
    const issue = page.getByTestId('issue').and(page.locator('[data-reason="unfunded"]'));
    await expect(issue).toBeVisible();
    await issue.getByTestId('issue-action').click();
    await expect(page.getByTestId('budget-tab-funding')).toHaveAttribute('aria-selected', 'true');
    // City issues stays beside the panel; Esc closes the panel first, then City issues.
    const issues = page.getByTestId('city-issues');
    expect(overlap((await issues.boundingBox())!, (await budget.boundingBox())!)).toBe(false);
    await page.keyboard.press('Escape');
    await expect(budget).toHaveCount(0);
    await expect(issues).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(issues).toHaveCount(0);

    // The log: the same order.
    await page.getByTestId('open-log').click();
    await expect(page.getByTestId('notification-log')).toBeVisible();
    await page.getByTestId('open-services').click();
    await expect(services).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(services).toHaveCount(0);
    await expect(page.getByTestId('notification-log')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('notification-log')).toHaveCount(0);

    // From the keyboard: the focus goes into the panel and back to the top bar button.
    await page.getByTestId('open-budget').focus();
    await page.keyboard.press('Enter');
    await expect(budget).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(budget.getByRole('button', { name: 'Close' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(budget).toHaveCount(0);
    await expect(page.getByTestId('open-budget')).toBeFocused();
    expect(errors).toEqual([]);
  });
});

// A new player's browser: the first steps checklist (P2-D49) steps aside for the panel and comes back.
// Below 1600 px City issues and the info panel stack into the panel's column (UX review Medium 7): the
// screen centre stays the map's and so does about half of the window, whatever is open.
test.describe('layout', () => {
  test.use({ storageState: NEW_PLAYER });

  for (const size of [
    { width: 1024, height: 640, free: 0.47 },
    { width: 1280, height: 800, free: 0.53 },
    { width: 1366, height: 768, free: 0.53 },
  ]) {
    test(`layout at ${size.width}×${size.height}: the budget panel keeps off the HUD panels and the map centre`, async ({ page }) => {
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
        const panels = await boxes(['budget-panel', ...ids]);
        for (let i = 0; i < panels.length; i++) {
          expect(panels[i]!.x + panels[i]!.width, `${panels[i]!.what} is on screen`).toBeLessThanOrEqual(size.width);
          for (let j = i + 1; j < panels.length; j++) {
            expect(overlap(panels[i]!, panels[j]!), `${panels[i]!.what} and ${panels[j]!.what}`).toBe(false);
          }
        }
      };
      const centre = { x: size.width / 2, y: size.height / 2 };
      /** The screen centre and at least `size.free` of the window show the map. */
      const roomy = async (what: string) => {
        const c = await mapCoverage(page);
        expect(c.centre, `${what}: the screen centre shows the map`).toBe(true);
        expect(c.free, `${what}: the share of the window that shows the map`).toBeGreaterThanOrEqual(size.free);
      };
      await expect(page.getByTestId('first-steps')).toBeVisible();
      await page.getByTestId('open-budget').click();
      await expect(page.getByTestId('budget-panel')).toBeVisible();
      await expect(page.getByTestId('first-steps')).toHaveCount(0); // it steps aside, the map centre stays clear
      expect(await onMap(page, centre), 'the screen centre shows the map').toBe(true);
      await check(['toolbar', 'demand-bars', 'overlay-toggle']);
      await roomy('the panel');
      // A service map: its legend at the left, the panel at the right.
      await pickMap(page, 'police');
      await check(['toolbar', 'demand-bars', 'overlay-toggle', 'overlay-legend']);
      await roomy('the panel and a map');
      // Inspecting the tile at the centre: the info panel stands left of the side panel.
      const tile = (await page.evaluate(([x, y]) => window.__city!.screenToTile(x!, y!), [centre.x, centre.y]))!;
      await clickTile(page, tile);
      await expect(page.getByTestId('info-panel')).toBeVisible();
      await check(['toolbar', 'demand-bars', 'overlay-toggle', 'overlay-legend', 'info-panel']);
      await roomy('the panel, a map and the info panel');
      // The palettes and the density picker above the toolbar (a tool drops the selection): the panel ends above them.
      for (const family of ['police', 'parks', 'power', 'waste'] as const) {
        await page.getByTestId(`tool-family-${family}`).click();
        await check(['toolbar', `tool-palette-${family}`, 'demand-bars', 'overlay-toggle']);
      }
      await page.getByTestId('tool-zone-r').click();
      await check(['toolbar', 'zone-density', 'demand-bars', 'overlay-toggle']);
      // City issues beside the panel.
      await page.getByTestId('open-issues').click();
      await expect(page.getByTestId('city-issues')).toBeVisible();
      await check(['toolbar', 'zone-density', 'demand-bars', 'overlay-toggle', 'city-issues']);
      await roomy('the panel and City issues');
      // All three: City issues at the top of the panel's column, the info panel at its bottom.
      await page.getByTestId('tool-inspect').click();
      await clickTile(page, tile);
      await expect(page.getByTestId('info-panel')).toBeVisible();
      await check(['toolbar', 'demand-bars', 'overlay-toggle', 'city-issues', 'info-panel']);
      await roomy('the panel, City issues and the info panel');
      await page.screenshot({ path: `test-results/shots/side-panel-${size.width}x${size.height}.png` });
      // Esc closes the panel, then City issues, then the selection: the checklist is back.
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('budget-panel')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('city-issues')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('info-panel')).toHaveCount(0);
      await expect(page.getByTestId('first-steps')).toBeVisible();
      expect(errors).toEqual([]);
    });
  }
});
