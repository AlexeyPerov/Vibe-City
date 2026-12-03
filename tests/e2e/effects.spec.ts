import { expect, test, type Page } from '@playwright/test';
import {
  aimAt,
  collectConsoleErrors,
  gotoGame,
  highwayFrame,
  hoverTile,
  preview,
  selectFamilyTool,
  selectTool,
  snapshot,
  waitForCameraIdle,
  type Tile,
} from './helpers.ts';

// What a building will do before it is placed (UX review Medium 2, DECISIONS P2-D55), like a player in
// demo-64: a coal power plant hovered next to homes draws its smoke and the tooltip counts the homes it
// pollutes (the same number the preview computed); far from homes the smoke is drawn but no line comes (on a
// new map: SC4 coal smoke reaches 16 tiles, P3-08, and demo-64 has no free spot that far from every lot); a
// police station hovered by a district with weak police says in how many homes it would cut crime (P3-05:
// its field with the station against the field now) — more than none, and only among the residents
// without full police that the Services panel shows. The debug API only aims and reads state. Paused
// (speed=0).

test.use({ viewport: { width: 1280, height: 800 } });

interface Sites {
  /** A free 4×4 (the coal plant, P3-00) with the most homes within 4 tiles. */
  smoky: Tile;
  /** A free 3×2 (the police station) with a road, its centre near the most homes far from every police station. */
  uncovered: Tile;
}

/** Footprints of the kinds the test places (w along x, h along y). */
const PLANT = { w: 4, h: 4 };
const STATION = { w: 3, h: 2 };

/** Free spots of the map for those footprints and what is around them (reading the map to aim only). */
async function sites(page: Page): Promise<Sites> {
  return page.evaluate(
    ([plant, station]) => {
      const c = window.__city!;
      const n = c.getSnapshot().mapSize;
      const tiles = Array.from({ length: n * n }, (_, i) => c.getTile(i % n, Math.floor(i / n))!);
      const at = (x: number, y: number) => (x < 0 || y < 0 || x >= n || y >= n ? null : tiles[y * n + x]!);
      type Size = { w: number; h: number };
      const cells = (x: number, y: number, s: Size) => {
        const out = [];
        for (let dy = 0; dy < s.h; dy++) for (let dx = 0; dx < s.w; dx++) out.push(at(x + dx, y + dy));
        return out;
      };
      const free = (x: number, y: number, s: Size): boolean =>
        cells(x, y, s).every((t) => t !== null && t.building === 0 && t.road === 0 && t.zone !== 4);
      const homes = tiles.filter((t) => t.buildingInfo?.kind === 'R' && t.buildingInfo.x === t.x && t.buildingInfo.y === t.y);
      const stations = tiles.filter((t) => t.buildingInfo?.kind === 'police_station' && t.buildingInfo.x === t.x && t.buildingInfo.y === t.y);
      // Chebyshev distance between a footprint of size `s` at (x, y) and a building's footprint.
      const dist = (x: number, y: number, s: Size, b: { x: number; y: number; w: number; h: number }): number =>
        Math.max(Math.max(0, b.x - (x + s.w - 1), x - (b.x + b.w - 1)), Math.max(0, b.y - (y + s.h - 1), y - (b.y + b.h - 1)));
      // Euclidean distance between footprint centres: the police field falls off from the centre (P3-05);
      // at more than half its radius (24) from every station a home has less than full police.
      const centre = (b: { x: number; y: number; w: number; h: number }) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
      const apart = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
      const half = 12;
      const weak = homes.filter((h) => stations.every((s) => apart(centre(s.buildingInfo!), centre(h.buildingInfo!)) > half));
      let smoky: { x: number; y: number; k: number } | null = null;
      let uncovered: { x: number; y: number; k: number } | null = null;
      for (let y = 2; y < n - 2 - plant.h; y++) {
        for (let x = 2; x < n - 2 - plant.w; x++) {
          if (free(x, y, plant)) {
            const near = homes.filter((h) => dist(x, y, plant, h.buildingInfo!) <= 4).length;
            if (!smoky || near > smoky.k) smoky = { x, y, k: near };
          }
          if (free(x, y, station)) {
            const road = cells(x, y, station).some((t) => t!.access === 1);
            const reach = weak.filter((h) => apart(centre({ x, y, ...station }), centre(h.buildingInfo!)) <= half).length;
            if (road && (!uncovered || reach > uncovered.k)) uncovered = { x, y, k: reach };
          }
        }
      }
      if (!smoky || !uncovered || smoky.k === 0 || uncovered.k === 0) throw new Error('demo-64 has the two kinds of spots');
      return { smoky: { x: smoky.x, y: smoky.y }, uncovered: { x: uncovered.x, y: uncovered.y } };
    },
    [PLANT, STATION] as const,
  );
}

/** The whole number after `prefix` in a line ("Pollutes 44 homes", "Would protect 1,189 more"). */
function countAfter(text: string | null, prefix: string): number {
  const m = new RegExp(`${prefix} ([\\d,]+)`).exec(text ?? '');
  expect(m, `"${prefix} N" in "${text}"`).not.toBeNull();
  return Number(m![1]!.replace(/,/g, ''));
}

test('a power plant: its smoke over the homes nearby, counted in the tooltip; a police station: homes whose crime it would cut', async ({ page }) => {
  test.slow(); // demo-64 and two placement previews on software WebGL: ~30 s alone, 55–60 s under a full run (P4-05)
  const errors = collectConsoleErrors(page);
  await gotoGame(page, { load: 'fixture:demo-64', speed: 0, autosave: 0 });
  const { smoky, uncovered } = await sites(page);
  // The first effect line; a plant has a second, its water (P4-04).
  const effect = page.getByTestId('tool-effect').first();

  // The city's police shortfall now, as the Services panel shows it: residents without full police (P3-05).
  await page.getByTestId('open-services').click();
  await expect(page.getByTestId('services-panel')).toBeVisible();
  const police = (await snapshot(page)).services!.services.find((s) => s.service === 'police')!;
  const shortfall = police.demand - police.served;
  expect(shortfall).toBeGreaterThan(0);
  await page.getByTestId('services-panel').getByRole('button', { name: 'Close' }).click();
  await expect(page.getByTestId('services-panel')).not.toBeVisible();

  // A power plant next to homes: the smoke line in the harm colour, the count the preview computed.
  await selectTool(page, 'place-coal_plant');
  await aimAt(page, smoky);
  await waitForCameraIdle(page);
  await hoverTile(page, smoky);
  await expect.poll(async () => (await preview(page))?.cmd).toEqual({ type: 'placeBuilding', kind: 'coal_plant', ...smoky });
  await expect(effect).toHaveText(/^Pollutes \d+ homes?.* nearby: up to -\d+ desirability$/);
  await expect(effect).toHaveAttribute('data-effect', 'harm');
  const near = await preview(page);
  const harm = near?.info?.type === 'placement' && near.info.effect?.type === 'pollution' ? near.info.effect.harm : null;
  expect(harm).not.toBeNull();
  const homes = countAfter(await effect.textContent(), 'Pollutes');
  expect(homes).toBeGreaterThan(0);
  expect(homes).toBe(harm!.homes);
  // Its water pollution (P4-04): the demo city as regrown by P4-08 has a water treatment plant whose −250 reaches 48
  // tiles, so the plant fouls no home's water here — the preview counts none and the tooltip has no second line.
  const water = near?.info?.type === 'placement' && near.info.effect?.type === 'pollution' ? near.info.effect.water : null;
  expect(water?.homes ?? 0).toBe(0);
  await expect(page.getByTestId('tool-effect')).toHaveCount(1);
  expect(await effect.textContent()).toContain(`up to -${harm!.most} desirability`);
  expect(harm!.tiles.length).toBeGreaterThan(homes); // the footprint is drawn around the plant

  // A police station by the district with weak police: the homes whose crime it would cut, in green.
  await selectFamilyTool(page, 'police', 'place-police_station');
  await aimAt(page, uncovered);
  await waitForCameraIdle(page);
  await hoverTile(page, uncovered);
  await expect.poll(async () => (await preview(page))?.cmd).toEqual({ type: 'placeBuilding', kind: 'police_station', ...uncovered });
  await expect(effect).toHaveText(/^Would cut crime in [\d,]+ homes? \([\d,]+ residents?\) by up to \d+$/);
  await expect(effect).toHaveAttribute('data-effect', 'gain');
  const cut = countAfter(await effect.textContent(), 'Would cut crime in');
  const p = await preview(page);
  const gain = p?.info?.type === 'placement' && p.info.effect?.type === 'police' ? p.info.effect.gain : null;
  expect(gain).toMatchObject({ strength: 200, radius: 24, homes: cut });
  expect(cut).toBeGreaterThan(0);
  expect(cut).toBeLessThanOrEqual(gain!.inReach);
  // Only homes below full police can gain: their residents are part of the shortfall.
  expect(gain!.residents).toBeLessThanOrEqual(shortfall);

  // Far from homes (a new map, nothing zoned): the smoke is still drawn, but nobody to pollute — no line.
  await gotoGame(page, { seed: 7, speed: 0, autosave: 0 });
  const at = await highwayFrame(page);
  const clean = at(30, 8);
  await selectTool(page, 'place-coal_plant');
  await hoverTile(page, clean);
  await expect.poll(async () => (await preview(page))?.cmd).toEqual({ type: 'placeBuilding', kind: 'coal_plant', ...clean });
  await expect(page.getByTestId('tool-tooltip')).toBeVisible();
  await expect(effect).toHaveCount(0);
  const far = await preview(page);
  expect(far?.info).toMatchObject({ type: 'placement', effect: { type: 'pollution', harm: { homes: 0, shops: 0, lots: 0 } } });
  const farHarm = far?.info?.type === 'placement' && far.info.effect?.type === 'pollution' ? far.info.effect.harm : null;
  expect(farHarm!.tiles.length).toBeGreaterThan(0); // the smoke over bare land
  expect(errors).toEqual([]);
});
