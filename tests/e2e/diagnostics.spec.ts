import { expect, test, type Page } from '@playwright/test';
import { advance, clickTile, collectConsoleErrors, gotoGame, snapshot, view, type Tile } from './helpers.ts';

// Diagnostics (P2-11): the city maps with their legends, the inspector of civic buildings and landfills,
// the city summary with a jump to the worst place and the fix, and alerts that are not repeated every
// month. demo-64 (regrown in P3-07) has four police and three fire stations, four primary schools, four
// clinics, plazas, a recycling center, a waste-to-energy plant and landfill tiles; its schools and clinics fall
// short of the city in places (overloads, out of reach); police and fire cover it as fields of strength (no
// places, P3-05, P3-06).

test.use({ viewport: { width: 1280, height: 800 } });

async function boot(page: Page): Promise<string[]> {
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { load: 'fixture:demo-64', speed: 0, autosave: 0 });
  return errors;
}

/** Buildings of a kind in the city (anchor tiles), read through the debug API. */
async function countKind(page: Page, kind: string): Promise<number> {
  return page.evaluate((k) => {
    const c = window.__city!;
    const n = c.getSnapshot().mapSize;
    let count = 0;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const b = c.getTile(x, y)!.buildingInfo;
        if (b?.kind === k && b.x === x && b.y === y) count += 1;
      }
    }
    return count;
  }, kind);
}

/** First tile of a civic kind or of the landfill zone, read through the debug API (aiming only). */
async function find(page: Page, what: string): Promise<Tile> {
  const tile = await page.evaluate((kind) => {
    const c = window.__city!;
    const n = c.getSnapshot().mapSize;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const t = c.getTile(x, y)!;
        if (kind === 'landfill' ? t.zone === 4 : t.buildingInfo?.kind === kind) return { x, y };
      }
    }
    return null;
  }, what);
  if (!tile) throw new Error(`no ${what} in the city`);
  return tile;
}

test('the city maps: buttons, legends with units, coverage and result views', async ({ page }) => {
  // Seven maps with a screenshot each on software WebGL: more than the default minute under a full run.
  test.slow();
  const errors = await boot(page);
  const legend = page.getByTestId('overlay-legend');
  for (const mode of ['parks', 'police', 'fire', 'education', 'health', 'waste'] as const) {
    await page.getByTestId(`overlay-${mode}`).click();
    await expect(legend).toHaveAttribute('data-mode', mode);
    await expect.poll(async () => (await view(page)).overlay.mode).toBe(mode);
    expect((await view(page)).overlay.dataBuilds).toBeGreaterThan(0);
    await page.screenshot({ path: `test-results/shots/map-${mode}.png` });
  }
  // Waste: street waste in units over the harmless backlog and landfill fill in percent.
  await expect(legend.getByTestId('legend-scale')).toHaveCount(2);
  await expect(legend.locator('[data-key="waste"]')).toContainText('Street waste, units above 4');
  await expect(legend.locator('[data-key="landfill"]')).toContainText('Landfill fill, %');

  // Police has no places (P3-05): its coverage is the strength of its field, a scale open above 100.
  await page.getByTestId('overlay-police').click();
  await expect(legend).toHaveAttribute('data-view', 'coverage');
  await expect(legend.locator('[data-testid="legend-scale"][data-key="police"]')).toContainText('Police strength');
  await expect(legend.getByTestId('legend-item')).toHaveCount(2);
  await expect.poll(async () => (await view(page)).overlay.mode).toBe('police');
  // Fire has no places either (P3-06): the strength of its field, a scale open above 100.
  await page.getByTestId('overlay-fire').click();
  await expect(legend).toHaveAttribute('data-view', 'coverage');
  await expect(legend.locator('[data-testid="legend-scale"][data-key="fireStrength"]')).toContainText('Fire strength');
  await expect(legend.getByTestId('legend-item')).toHaveCount(2);
  // A service with places shows what the allocation gave each building, not the radius: the categories
  // tell places from reach. The legend switches to the indicator the service moves.
  await page.getByTestId('overlay-education').click();
  await expect(legend).toHaveAttribute('data-view', 'coverage');
  await expect(legend.getByTestId('legend-item')).toHaveCount(8);
  await expect(legend.locator('[data-key="over_capacity"]')).toHaveText('In reach, but no places left');
  await expect(legend.locator('[data-key="out_of_range"]')).toHaveText('Out of reach of any');
  // Colour vision (P2-D59): the states where nothing serves a building, and a stopped station, are striped.
  const striped = await legend.locator('[data-testid="legend-item"][data-pattern="stripes"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-key')));
  expect(striped).toEqual(['out_of_range', 'not_working', 'no_road', 'facility_down']);
  // The demo city as regrown by P5-02 has homes beyond its four schools' reach (P3-07): the education map stripes them
  // (out of reach), the rest are served or short of places.
  await page.getByTestId('overlay-health').click();
  await expect(legend).toHaveAttribute('data-mode', 'health');
  await page.getByTestId('overlay-education').click();
  await expect(legend).toHaveAttribute('data-mode', 'education');
  await expect.poll(async () => (await view(page)).overlay.mode).toBe('education');
  expect((await view(page)).overlay.patterned).toBeGreaterThan(0);
  await page.getByTestId('legend-view-result').click();
  await expect(legend).toHaveAttribute('data-view', 'result');
  await expect(legend.locator('[data-testid="legend-scale"][data-key="education"]')).toBeVisible();
  await page.getByTestId('overlay-fire').click();
  await expect(legend.locator('[data-testid="legend-scale"][data-key="fire"]')).toContainText('Fire risk, 0–100');
  await page.getByTestId('overlay-police').click();
  await expect(legend.locator('[data-testid="legend-scale"][data-key="crime"]')).toContainText('Crime, 0–100');
  expect((await snapshot(page)).overlayView).toBe('result');
  expect((await view(page)).overlay.view).toBe('result');
  // The view is the service maps' own: the next one opens on it too.
  await page.getByTestId('overlay-health').click();
  await expect(legend.locator('[data-testid="legend-scale"][data-key="health"]')).toBeVisible();
  await page.screenshot({ path: 'test-results/shots/map-health-result.png' });
  await page.getByTestId('legend-view-coverage').click();
  await expect(legend).toHaveAttribute('data-view', 'coverage');
  expect(errors).toEqual([]);
});

test('the inspector of a fire station and of a landfill tile: status, field, upkeep; mass and when it can be dezoned', async ({ page }) => {
  const errors = await boot(page);
  const station = await find(page, 'fire_station');
  await clickTile(page, station);
  const info = page.getByTestId('info-panel');
  await expect(info.getByTestId('info-facility')).toHaveAttribute('data-status', 'working');
  const details = (await snapshot(page)).selected!.building!;
  const f = details.facility!;
  await expect(info.getByTestId('building-funding-staff-level')).toHaveText(`${f.funding}%`); // the building window's slider (P3-13)
  // A field, no places (P3-06): the strength at its centre and how far it reaches, no load and no overload.
  expect(f).toMatchObject({ served: null, overloaded: false, nominal: 200, effective: 200, radius: 24 });
  await expect(info.getByTestId('info-facility-capacity')).toHaveText('200 strength');
  await expect(info.getByTestId('info-serves')).toHaveCount(0);
  await expect(info.getByTestId('info-facility')).toContainText('Strength falls to a quarter at 24 tiles from its centre');
  // A station's upkeep is by its funding slider in the building window (P3-13).
  await expect(info.getByTestId('building-funding-upkeep')).toHaveText(`$${details.upkeep}/mo`);
  await expect(info.getByTestId('info-overloaded')).toHaveCount(0);
  // The primary school at (29, 30) gives all it has while homes in its reach go short: the overload marker's
  // rule (demo-64 as regrown by P5-03: ~690 pupils for 500 places) — more users than places, its grade below 5.
  await clickTile(page, { x: 29, y: 30 });
  await expect(info.getByTestId('info-facility')).toHaveAttribute('data-status', 'working');
  const school = (await snapshot(page)).selected!.building!;
  expect(school.kind).toBe('primary_school');
  expect(school.facility).toMatchObject({ overloaded: true, nominal: 500, effective: 500, served: 500, radius: 24 });
  expect(school.facility!.grade!).toBeLessThan(5);
  await expect(info.getByTestId('info-overloaded')).toBeVisible();
  await expect(info.getByTestId('info-grade')).toContainText(`of 5: 500 places for ${Math.round(school.facility!.users!).toLocaleString('en-US')} pupils`);
  await expect(info.getByTestId('info-facility')).toContainText('Takes pupils from homes within 24 tiles of its centre');
  // A police headquarters (P3-05): no places and no overload — the strength at its centre and the radius of
  // its field (P5-03's demo city has a headquarters and kiosks, no station).
  await clickTile(page, await find(page, 'police_headquarters'));
  await expect(info.getByTestId('info-facility')).toHaveAttribute('data-status', 'working');
  const police = (await snapshot(page)).selected!.building!;
  expect(police.kind).toBe('police_headquarters');
  expect(police.facility).toMatchObject({ overloaded: false, served: null, nominal: 300, effective: 300, radius: 37 });
  await expect(info.getByTestId('info-facility-capacity')).toHaveText('300 strength');
  await expect(info.getByTestId('info-serves')).toHaveCount(0);
  await expect(info.getByTestId('info-facility')).toContainText('Strength fades out at 37 tiles from its centre');

  const landfill = await find(page, 'landfill');
  await clickTile(page, landfill);
  const tile = (await snapshot(page)).selected!;
  const l = tile.landfill!;
  await expect(info.getByTestId('info-landfill')).toBeVisible();
  await expect(info.getByTestId('info-landfill-stored')).toContainText(`${l.stored.toLocaleString('en-US')} of ${l.capacity.toLocaleString('en-US')} units`);
  await expect(info.getByTestId('info-landfill-dezone')).toContainText(l.canDezone ? 'can be removed' : 'Only once empty');
  // A landfill does not grow: no "why isn't it growing" section.
  await expect(info.getByTestId('growth-blockers')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('the city summary ranks causes, jumps to the worst place and offers the fix', async ({ page }) => {
  const errors = await boot(page);
  const button = page.getByTestId('open-issues');
  const s = await snapshot(page);
  await expect(button).toHaveAttribute('aria-label', `City issues (${s.issueSummary.count})`);
  await button.click();
  const panel = page.getByTestId('city-issues');
  await expect(panel).toBeVisible();
  // The panel lists what the summary computed, in its order.
  const codes = await panel.getByTestId('issue').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-code')}/${e.getAttribute('data-service') ?? ''}`));
  expect(codes).toEqual(s.issues!.map((p) => `${p.code}/${p.service ?? ''}`));
  const first = s.issues!.find((p) => !p.cityWide)!;
  await page.screenshot({ path: 'test-results/shots/city-issues.png' });

  // "Show": the camera goes to the worst place and the inspector opens on it.
  const issue = panel.getByTestId('issue').filter({ has: page.locator(`[data-testid="issue-affected"]`) }).first();
  await issue.getByTestId('issue-show').click();
  const x = first.exampleTile! % s.mapSize;
  const y = Math.floor(first.exampleTile! / s.mapSize);
  await expect(page.getByTestId('info-coords')).toHaveText(`Tile ${x}, ${y}`);
  await expect.poll(async () => (await view(page)).target).toEqual({ x: x + 0.5, y: y + 0.5 });
  // The inspector says the same cause for that building.
  const service = (await snapshot(page)).selected!.building!.zoneInfo!.services.find((v) => v.service === first.service)!;
  expect(service.gap).toBe(first.code === 'service_over_capacity' ? 'over_capacity' : 'out_of_range'); // out of reach, or none yet

  // The fix: the building tool of that service, with its coverage map (a place short of funding offers the budget
  // first: its build button is the one that builds).
  await issue.getByTestId('issue-action').nth(first.actions.findIndex((a) => a.kind === 'build')).click();
  await expect(panel).toHaveCount(0);
  const after = await snapshot(page);
  // P3-13: the tool of the kind the fix builds (each kind has its own tool), the family's first.
  const FIX_KIND: Record<string, string> = { police: 'police_station', fire: 'fire_station', education: 'primary_school', health: 'clinic' };
  expect(after.tool).toBe(`place-${FIX_KIND[first.service!]}`);
  expect(after.overlay).toBe(first.service);
  expect(after.overlayView).toBe('coverage');
  expect(errors).toEqual([]);
});

test('alerts: one per cause, not every month; recovery is summed up; a funding fix opens the budget', async ({ page }) => {
  const errors = await boot(page);
  // Police funding to 0 in the budget window, like a player.
  await page.getByTestId('open-budget').click();
  await page.getByTestId('budget-tab-funding').click();
  await page.getByTestId('funding-police').fill('0');
  await expect(page.getByTestId('funding-level-police')).toHaveText('0%');
  await page.getByTestId('budget-panel').getByRole('button', { name: 'Close' }).click();
  await expect(page.getByTestId('budget-panel')).toHaveCount(0);

  await advance(page, 30);
  const stopped = (await snapshot(page)).notifications.filter((n) => n.key === 'facilities_stopped');
  // One alert for the cause, however many stations it stops.
  expect(stopped).toHaveLength(1);
  // Every police building: stations and kiosks (the P3-15 player builds both).
  const police = (await countKind(page, 'police_station')) + (await countKind(page, 'police_post')) + (await countKind(page, 'police_headquarters'));
  expect(stopped[0]!.params).toMatchObject({ reason: 'unfunded', count: police });
  // Months go by with the station still unfunded: no new alert for it — one entry in the log.
  await advance(page, 90);
  expect((await snapshot(page)).notifications.filter((n) => n.key === 'facilities_stopped')).toHaveLength(1);
  await page.getByTestId('open-log').click();
  const entries = page.getByTestId('notification-entry').filter({ hasText: 'Civic buildings unfunded' });
  await expect(entries).toHaveCount(1);
  await expect(entries).toContainText('its department is funded at 0%');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('notification-log')).toHaveCount(0);

  // The summary names the cause and its fix: the police funding in the budget window.
  await page.getByTestId('open-issues').click();
  const issue = page.getByTestId('issue').and(page.locator('[data-reason="unfunded"]'));
  await expect(issue).toContainText('Civic buildings unfunded');
  await issue.getByTestId('issue-action').click();
  await expect(page.getByTestId('budget-tab-funding')).toHaveAttribute('aria-selected', 'true');
  await page.getByTestId('funding-police').fill('100');
  await expect(page.getByTestId('funding-level-police')).toHaveText('100%');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('budget-panel')).toHaveCount(0);
  await expect(page.getByTestId('city-issues')).toBeVisible(); // Esc closed the window only

  await advance(page, 30);
  const recovered = (await snapshot(page)).notifications.filter((n) => n.key === 'recovered');
  expect(recovered).toHaveLength(1);
  expect(recovered[0]!.params.items).toContain('stopped:unfunded');
  expect(errors).toEqual([]);
});
