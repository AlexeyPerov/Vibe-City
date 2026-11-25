import { expect, test, type Locator, type Page } from '@playwright/test';
import type { CityProblem } from '../../src/core/contracts.ts';
import { aimAt, collectConsoleErrors, gotoGame, hoverTile, mapCoverage, preview, snapshot, tileInfo, waitForCameraIdle, type Tile } from './helpers.ts';

// City issues follows a fix (UX review Low 1, DECISIONS P2-D61), like a player: a build fix folds the list
// into a bar under the top bar that names the cause and its residents and jobs as the core ranks them now;
// after placing the building the bar shows the new numbers (or "Resolved") without reopening anything,
// and leaving the tool (Esc) or "Back to City issues" brings the list back where it was, the cause marked.
// The debug API only aims, steps time and reads state; the numbers are compared with the core's ranking.

const fmt = (n: number) => n.toLocaleString('en-US');

type Box = { x: number; y: number; width: number; height: number };
const overlap = (a: Box, b: Box): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** The cause in the ranking of the snapshot (the bar or the list watches it, so every snapshot ranks it). */
async function cause(page: Page, code: CityProblem['code'], service: CityProblem['service']): Promise<CityProblem | null> {
  const issues = (await snapshot(page)).issues;
  expect(issues, 'the snapshot carries the ranking while City issues or its bar is open').not.toBeNull();
  return issues!.find((p) => p.code === code && p.service === service) ?? null;
}

/** Footprints of the stations the fixes build (P3-00 catalog: w along x, h along y). */
const FOOTPRINT: Record<string, { w: number; h: number }> = { fire_station: { w: 1, h: 2 }, police_station: { w: 3, h: 2 } };

/**
 * A free, unzoned footprint of a station of `kind` with a road in reach (radius `radius`): the one whose
 * reach takes in the most active buildings of the zones that need the service (`zones`) that no station of
 * that kind reaches now (reading the map only to aim the mouse). The reach is Chebyshev from the footprint
 * (the allocated services), or — `fromCentre` — below `radius` between footprint centres (the police and
 * fire fields of P3-05 and P3-06, which reach as far as their radius from the centre).
 */
async function stationSite(page: Page, kind: string, radius: number, zones: string[], fromCentre = false): Promise<{ site: Tile; reached: number }> {
  const size = FOOTPRINT[kind]!;
  const found = await page.evaluate(
    ([k, r, z, s, centre]) => {
      const c = window.__city!;
      const n = c.getSnapshot().mapSize;
      const tiles = Array.from({ length: n * n }, (_, i) => c.getTile(i % n, Math.floor(i / n))!);
      const at = (x: number, y: number) => tiles[y * n + x]!;
      const anchors = (pick: (kind: string) => boolean) =>
        tiles.filter((t) => t.buildingInfo && pick(t.buildingInfo.kind) && t.buildingInfo.x === t.x && t.buildingInfo.y === t.y).map((t) => t.buildingInfo!);
      type Box = { x: number; y: number; w: number; h: number };
      // Chebyshev distance between two footprints (the reach rule of the services), or between their
      // centres (Euclidean) for a field; within the radius when below it.
      const chebyshev = (a: Box, b: Box) =>
        Math.max(Math.max(0, b.x - (a.x + a.w - 1), a.x - (b.x + b.w - 1)), Math.max(0, b.y - (a.y + a.h - 1), a.y - (b.y + b.h - 1)));
      const dist = (a: Box, b: Box) => (centre ? Math.hypot(a.x + a.w / 2 - b.x - b.w / 2, a.y + a.h / 2 - b.y - b.h / 2) + 0.5 : chebyshev(a, b));
      const stations = anchors((kind) => kind === k);
      // The consumers of the service: active buildings of its zones (construction sites are not).
      const lots = anchors((kind) => (z as string[]).includes(kind)).filter((b) => b.state === 'active');
      const away = lots.filter((b) => stations.every((st) => dist(st, b) > (r as number)));
      let best: { x: number; y: number; reached: number } | null = null;
      for (let y = 1; y + s.h < n; y++) {
        for (let x = 1; x + s.w < n; x++) {
          const cells = [];
          for (let dy = 0; dy < s.h; dy++) for (let dx = 0; dx < s.w; dx++) cells.push(at(x + dx, y + dy));
          if (cells.some((t) => t.building !== 0 || t.road !== 0 || t.zone !== 0) || !cells.some((t) => t.access === 1)) continue;
          const reached = away.filter((b) => dist({ x, y, ...s }, b) <= (r as number)).length;
          if (!best || reached > best.reached) best = { x, y, reached };
        }
      }
      return best && { site: { x: best.x, y: best.y }, reached: best.reached };
    },
    [kind, radius, zones, size, fromCentre] as const,
  );
  expect(found, `a free ${size.w}×${size.h} with a road for a ${kind}`).not.toBeNull();
  return found!;
}

/** Places the current building tool's building at `site` with a click, like a player. */
async function placeAt(page: Page, site: Tile, kind: string): Promise<void> {
  await aimAt(page, site);
  await waitForCameraIdle(page);
  await hoverTile(page, site); // fails if the bar or another panel covers the spot
  await expect.poll(async () => (await preview(page))?.cmd).toEqual({ type: 'placeBuilding', kind, x: site.x, y: site.y });
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(async () => (await tileInfo(page, site)).buildingInfo?.kind).toBe(kind);
}

/** Whether `item` is fully inside the visible part of the list's scroll area. */
async function inView(list: Locator, item: Locator): Promise<boolean> {
  const scroller = await list.locator('.scroll').boundingBox();
  const box = await item.boundingBox();
  return !!scroller && !!box && box.y >= scroller.y - 1 && box.y + box.height <= scroller.y + scroller.height + 1;
}

test.describe('at 1280×800', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('demo-64: "Build a fire station" folds the list into a bar; after the build it shows fewer residents; Esc brings the list back, the cause marked', async ({ page }) => {
    const errors = collectConsoleErrors(page);
    await gotoGame(page, { load: 'fixture:demo-64', speed: 0, autosave: 0 });
    await page.getByTestId('open-issues').click();
    const list = page.getByTestId('city-issues');
    const fire = list.locator('[data-testid="issue"][data-code="service_out_of_range"][data-service="fire"]');
    await expect(fire).toContainText('Fire protection: out of reach');
    const before = (await cause(page, 'service_out_of_range', 'fire'))!;
    expect(before.affected).toBeGreaterThan(0);

    // The fix: the fire station tool and the fire coverage map; the list folds into the bar.
    await fire.getByRole('button', { name: 'Build a fire station' }).click();
    await expect(list).toHaveCount(0);
    const bar = page.getByTestId('issue-fix');
    await expect(bar).toBeVisible();
    await expect(bar).toHaveAttribute('data-state', 'same');
    await expect(bar.getByTestId('issue-fix-title')).toHaveText('Fire protection: out of reach');
    await expect(bar.getByTestId('issue-fix-now')).toHaveText(`${fmt(before.affected)} residents and jobs · ${fmt(before.count)} buildings`);
    await expect(bar.getByTestId('issue-fix-was')).toHaveCount(0);
    expect(await snapshot(page)).toMatchObject({ tool: 'place-fire_station', overlay: 'fire', overlayView: 'coverage' });

    // A station where the map shows the most houses out of reach: placed through the bar-free map.
    // Fire is a field since P3-06: 24 tiles from the centre, like the police station below.
    const { site, reached } = await stationSite(page, 'fire_station', 24, ['R', 'C', 'I'], true);
    expect(reached).toBeGreaterThan(0);
    await placeAt(page, site, 'fire_station');

    // The bar, without reopening anything: the core's new count for the same cause, and what it was.
    await expect(bar).toHaveAttribute('data-state', /changed|resolved/);
    const now = await cause(page, 'service_out_of_range', 'fire');
    expect(now?.affected ?? 0).toBeLessThan(before.affected);
    await expect(bar.getByTestId('issue-fix-was')).toHaveText(`was ${fmt(before.affected)} residents and jobs`);
    if (now) await expect(bar.getByTestId('issue-fix-now')).toHaveText(`${fmt(now.affected)} residents and jobs · ${fmt(now.count)} buildings`);
    else await expect(bar.getByTestId('issue-fix-now')).toHaveText('Resolved');
    // The tool stays in hand for another station.
    expect((await snapshot(page)).tool).toBe('place-fire_station');

    // Esc: back to Inspect, and the list comes back by itself with the cause marked and in view.
    await page.keyboard.press('Escape');
    await expect(list).toBeVisible();
    expect((await snapshot(page)).tool).toBe('inspect');
    await expect(bar).toHaveCount(0);
    const marked = list.locator('[data-fixed]');
    await expect(marked).toHaveCount(1);
    await expect(marked).toContainText('Your last fix');
    await expect(marked).toContainText(`was ${fmt(before.affected)} residents and jobs`);
    if (now) {
      await expect(marked).toHaveAttribute('data-code', 'service_out_of_range');
      await expect(marked).toHaveAttribute('data-service', 'fire');
      await expect(marked.getByTestId('issue-affected')).toHaveText(`${fmt(now.affected)} residents and jobs · ${fmt(now.count)} buildings`);
    }
    expect(await inView(list, marked)).toBe(true);
    // The list still follows the core's order.
    const order = await list.getByTestId('issue').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-code')}/${e.getAttribute('data-service') ?? ''}`));
    expect(order).toEqual((await snapshot(page)).issues!.map((p) => `${p.code}/${p.service ?? ''}`));

    // The next Esc closes the list; the fix is over: Inspect again does not bring it back.
    await page.keyboard.press('Escape');
    await expect(list).toHaveCount(0);
    await page.getByTestId('tool-road').click();
    await page.getByTestId('tool-inspect').click();
    await expect(list).toHaveCount(0);
    await expect(bar).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('e2e-start: a station that resolves its cause — "Resolved" in the bar; Back to City issues: the list where it was, the notes open, the mark where the cause stood', async ({ page }) => {
    const errors = collectConsoleErrors(page);
    await gotoGame(page, { load: 'fixture:e2e-start', speed: 0, autosave: 0 });
    await page.getByTestId('open-issues').click();
    const list = page.getByTestId('city-issues');
    // A town below 1,000 residents: the service gaps are folded under "Not needed yet".
    const later = list.getByTestId('issues-later');
    await later.locator('summary').click();
    await expect(later).toHaveAttribute('open', '');
    const notes = later.getByTestId('issue');
    const codes = await notes.evaluateAll((els) => els.map((e) => e.getAttribute('data-service')));
    const index = codes.indexOf('police');
    expect(index).toBeGreaterThanOrEqual(0);
    const police = later.locator('[data-testid="issue"][data-service="police"]');
    await expect(police).toContainText('Police: no police station yet');
    const before = (await cause(page, 'service_missing', 'police'))!;
    // The player scrolls down to it.
    const box = (await list.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 160);
    await expect.poll(() => list.locator('.scroll').evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await police.getByRole('button', { name: 'Build a police station' }).click();
    const bar = page.getByTestId('issue-fix');
    await expect(bar.getByTestId('issue-fix-title')).toHaveText('Police: no police station yet');
    await expect(bar.getByTestId('issue-fix-show')).toBeVisible();

    // A station within reach of the whole little town: the cause is gone from the ranking — at once, while
    // it is being built (its homes are not counted, as for the other services). The police field reaches
    // homes, shops and factories, 24 tiles from its centre (P3-05).
    const { site, reached } = await stationSite(page, 'police_station', 24, ['R', 'C', 'I'], true);
    expect(reached).toBeGreaterThan(0);
    await placeAt(page, site, 'police_station');
    await expect(bar).toHaveAttribute('data-state', 'resolved');
    expect(await cause(page, 'service_missing', 'police')).toBeNull();
    expect(await cause(page, 'service_out_of_range', 'police')).toBeNull();
    await expect(bar.getByTestId('issue-fix-now')).toHaveText('Resolved');
    await expect(bar.getByTestId('issue-fix-was')).toHaveText(`was ${fmt(before.affected)} residents and jobs`);
    await expect(bar.getByTestId('issue-fix-show')).toHaveCount(0); // nothing left to show

    // Back to City issues: the list, the notes open again, the cause marked "Resolved" where it stood.
    await bar.getByTestId('issue-fix-back').click();
    await expect(list).toBeVisible();
    await expect(bar).toHaveCount(0);
    expect((await snapshot(page)).tool).toBe('place-police_station'); // the tool stays
    await expect(later).toHaveAttribute('open', '');
    const resolved = later.getByTestId('issue-resolved');
    await expect(resolved).toContainText('Police: no police station yet');
    await expect(resolved).toContainText('Resolved');
    await expect(resolved).toContainText(`was ${fmt(before.affected)} residents and jobs`);
    const rows = await later.locator('ol > li').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
    expect(rows.indexOf('issue-resolved')).toBe(index);
    expect(await list.locator('.scroll').evaluate((el) => el.scrollTop)).toBeGreaterThan(0); // not back at the top
    expect(await inView(list, resolved)).toBe(true);

    // Closing the list ends the fix: no bar, and leaving the tool does not bring the list back.
    await list.getByRole('button', { name: 'Close city issues' }).click();
    await expect(list).toHaveCount(0);
    await expect(bar).toHaveCount(0);
    await page.keyboard.press('Escape');
    expect((await snapshot(page)).tool).toBe('inspect');
    await expect(list).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

// The bar at the three window sizes of the review: a toast's size at the top of the right column, clear of
// the palette, the fix's map legend and the toolbar; left of an open Budget panel; the centre stays the map's.
for (const size of [
  { width: 1024, height: 640, bar: 0.6, budget: 0.4 },
  { width: 1280, height: 800, bar: 0.7, budget: 0.48 },
  { width: 1366, height: 768, bar: 0.7, budget: 0.48 },
]) {
  test(`demo-64 at ${size.width}×${size.height}: the fix bar keeps the map clear`, async ({ page }) => {
    await page.setViewportSize(size);
    const errors = collectConsoleErrors(page);
    await gotoGame(page, { load: 'fixture:demo-64', speed: 0, autosave: 0 });
    const roomy = async (what: string, min: number) => {
      await page.mouse.move(size.width / 2, size.height - 4);
      const c = await mapCoverage(page);
      expect(c.centre, `${what}: the screen centre shows the map`).toBe(true);
      expect(c.free, `${what}: the share of the window that shows the map`).toBeGreaterThanOrEqual(min);
    };
    const panels = async (ids: string[]) => {
      const boxes = await Promise.all(ids.map(async (id) => (await page.getByTestId(id).boundingBox())!));
      const cards = await page.evaluate(() =>
        [...document.querySelectorAll('.top .hud-panel')].map((el) => {
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, height: r.height };
        }),
      );
      const all = [...cards.map((b, k) => ({ id: `top card ${k}`, b })), ...ids.map((id, k) => ({ id, b: boxes[k]! }))];
      for (let i = 0; i < all.length; i++) {
        expect(all[i]!.b.y + all[i]!.b.height, `${all[i]!.id} is on screen`).toBeLessThanOrEqual(size.height);
        for (let j = i + 1; j < all.length; j++) expect(overlap(all[i]!.b, all[j]!.b), `${all[i]!.id} and ${all[j]!.id}`).toBe(false);
      }
    };
    await page.getByTestId('open-issues').click();
    await page.locator('[data-testid="issue"][data-code="service_out_of_range"][data-service="fire"]').getByRole('button', { name: 'Build a fire station' }).click();
    await expect(page.getByTestId('issue-fix')).toBeVisible();
    await expect(page.getByTestId('overlay-legend')).toHaveAttribute('data-mode', 'fire');
    await panels(['issue-fix', 'overlay-legend', 'overlay-toggle', 'demand-bars', 'toolbar', 'tool-palette-fire']);
    await roomy('the fix bar, the palette and the fire map', size.bar);
    // The bar is as high as a toast or two, not a list.
    expect((await page.getByTestId('issue-fix').boundingBox())!.height).toBeLessThan(120);
    // The budget beside it (the bar keeps left of the panel, like the toasts).
    await page.getByTestId('open-budget').click();
    await expect(page.getByTestId('budget-panel')).toBeVisible();
    await panels(['issue-fix', 'budget-panel', 'overlay-legend', 'overlay-toggle', 'demand-bars', 'toolbar', 'tool-palette-fire']);
    await roomy('the fix bar and the budget', size.budget);
    await page.screenshot({ path: `test-results/shots/issue-fix-${size.width}x${size.height}.png` });
    // Esc closes the budget first, then leaves the tool: the list is back.
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('budget-panel')).toHaveCount(0);
    await expect(page.getByTestId('issue-fix')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('city-issues')).toBeVisible();
    expect(errors).toEqual([]);
  });
}
