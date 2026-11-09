import { expect, test, type Page } from '@playwright/test';

// Buildings and decor on the map (T12): every kind, stage and state through the debug spawn command,
// one chunk rebuilt per changed building, trees giving way to roads and buildings, lamps along
// streets, growth effects, the draw-call budget with shadows. Seed 42 on 64×64: highway on row 39.

test.use({ viewport: { width: 1280, height: 800 } });

async function boot(page: Page, errors: string[]): Promise<void> {
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console: ${msg.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  await page.goto('/?seed=42&speed=0');
  await expect(page).toHaveTitle('City Builder');
  await page.waitForFunction(() => (window.__city?.perf().drawCalls ?? 0) > 0, undefined, { timeout: 30_000 });
}

const settle = (page: Page) => expect.poll(() => page.evaluate(() => window.__cityDev!.renderer!.chunks.stats.pending)).toBe(0);
const buildingBuilds = (page: Page) => page.evaluate(() => window.__cityDev!.renderer!.chunks.timing('buildings').builds);

test('every kind, stage and state is drawn; one changed building rebuilds one chunk; draw calls stay in budget', async ({ page }) => {
  const errors: string[] = [];
  await boot(page, errors);
  const spawned = await page.evaluate(() => {
    const city = window.__city!;
    const road = (x0: number, y0: number, x1: number, y1: number): boolean => {
      const path = [];
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) path.push({ x, y });
      return city.dispatch({ type: 'buildRoad', path }).ok;
    };
    const ok = [road(20, 20, 20, 38), road(21, 25, 40, 25), road(21, 31, 40, 31)];
    let x = 21;
    for (const kind of ['R', 'C', 'I'] as const) {
      for (const level of [1, 2, 3] as const) {
        ok.push(city.debugSpawn({ kind, x, y: 24, level }).ok);
        ok.push(city.debugSpawn({ kind, x, y: 26, level, state: 'abandoned' }).ok);
        ok.push(city.debugSpawn({ kind, x, y: 30, level, state: 'construction' }).ok);
        x++;
      }
    }
    ok.push(city.debugSpawn({ kind: 'R', x: 31, y: 32, w: 2 }).ok);
    ok.push(city.debugSpawn({ kind: 'C', x: 33, y: 32, w: 2, state: 'construction' }).ok);
    ok.push(city.debugSpawn({ kind: 'power_plant', x: 35, y: 32 }).ok);
    ok.push(city.debugSpawn({ kind: 'water_pump', x: 37, y: 32 }).ok);
    // A 2×2 over the chunk corner: anchor in chunk 6, footprint into 7, 10 and 11.
    ok.push(city.debugSpawn({ kind: 'I', x: 47, y: 31, w: 2 }).ok);
    return ok;
  });
  expect(spawned.every(Boolean)).toBe(true);
  await settle(page);
  const drawn = await page.evaluate(() => {
    const r = window.__cityDev!.renderer!;
    const enabled = (chunk: number): boolean => r.chunks.getMesh('buildings', chunk)?.isEnabled() ?? false;
    return { stats: r.buildings.stats, chunks: [5, 6, 7, 9, 10, 11].map(enabled) };
  });
  expect(drawn.stats.buildings).toBe(27 + 5);
  expect(drawn.stats.triangles).toBeGreaterThan(10_000);
  expect(drawn.chunks).toEqual([true, true, false, true, true, false]);

  // One house changes (bulldozed, then a stage-3 one in its place): one building chunk each time.
  const before = await buildingBuilds(page);
  expect(await page.evaluate(() => window.__city!.dispatch({ type: 'bulldoze', rect: { x: 22, y: 24, w: 1, h: 1 } }).ok)).toBe(true);
  await settle(page);
  expect((await buildingBuilds(page)) - before).toBe(1);
  expect(await page.evaluate(() => window.__city!.debugSpawn({ kind: 'R', x: 22, y: 24, level: 3 }).ok)).toBe(true);
  await settle(page);
  expect((await buildingBuilds(page)) - before).toBe(2);
  expect(await page.evaluate(() => window.__cityDev!.renderer!.effects.spawned)).toBeGreaterThan(30);

  await page.keyboard.press('g');
  // Ground 16 + skirt + grid, 4 building chunks × (main + shadow pass), decor hosts × 2.
  await expect.poll(() => page.evaluate(() => window.__city!.perf().drawCalls)).toBeGreaterThan(26);
  const perf = await page.evaluate(() => window.__city!.perf());
  expect(perf.drawCalls).toBeLessThanOrEqual(150);
  expect(perf.buildingChunkBuilds).toBeGreaterThan(0);
  await page.evaluate(() => {
    const camera = window.__cityDev!.renderer!.camera;
    camera.setZoom(14);
    camera.focus(30, 28);
  });
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await page.screenshot({ path: 'test-results/shots/buildings-kinds.png' });
  expect(errors).toEqual([]);
});

test('trees give way to roads and buildings; lamps line straight streets', async ({ page }) => {
  const errors: string[] = [];
  await boot(page, errors);
  // A tree tile of seed 42 and its trees.
  const { x, y, before } = await page.evaluate(() => {
    const city = window.__city!;
    for (let ty = 2; ty < 60; ty++) {
      for (let tx = 2; tx < 60; tx++) {
        const t = city.getTile(tx, ty)!;
        if (t.tree > 0 && t.road === 0 && city.getTile(tx, ty + 1)!.tree > 0) {
          return { x: tx, y: ty, before: window.__cityDev!.renderer!.decor.store.slotsOf(ty * 64 + tx).length };
        }
      }
    }
    throw new Error('no tree tile');
  });
  expect(before).toBeGreaterThan(0);
  const after = await page.evaluate(
    ([tx, ty]) => {
      const city = window.__city!;
      const road = city.dispatch({ type: 'buildRoad', path: [{ x: tx!, y: ty! }] }).ok;
      const house = city.debugSpawn({ kind: 'R', x: tx!, y: ty! + 1 }).ok;
      return new Promise<{ road: boolean; house: boolean; onRoad: number; underHouse: number }>((done) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const store = window.__cityDev!.renderer!.decor.store;
            done({
              road,
              house,
              onRoad: store.slotsOf(ty! * 64 + tx!).filter((s) => s.template !== 'street-lamp').length,
              underHouse: store.slotsOf((ty! + 1) * 64 + tx!).length,
            });
          }),
        ),
      );
    },
    [x, y],
  );
  expect(after).toMatchObject({ road: true, house: true, onRoad: 0, underHouse: 0 });
  // A straight street across the highway (x = 8, y = 30…50) gets lamps every 3–4 tiles; the crossing
  // and the dead ends get none.
  const lamps = await page.evaluate(() => {
    const path = [];
    for (let ty = 30; ty <= 50; ty++) path.push({ x: 8, y: ty });
    const ok = window.__city!.dispatch({ type: 'buildRoad', path }).ok;
    return new Promise<{ ok: boolean; byTile: number[] }>((done) =>
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const store = window.__cityDev!.renderer!.decor.store;
          const byTile = [];
          for (let ty = 30; ty <= 50; ty++) byTile.push(store.slotsOf(ty * 64 + 8).filter((s) => s.template === 'street-lamp').length);
          done({ ok, byTile });
        }),
      ),
    );
  });
  expect(lamps.ok).toBe(true);
  expect(lamps.byTile.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(4);
  expect([lamps.byTile[0], lamps.byTile[39 - 30], lamps.byTile[20]]).toEqual([0, 0, 0]);
  expect(errors).toEqual([]);
});
