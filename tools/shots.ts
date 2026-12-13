// `npm run shots` (T18): screenshots of the game for visual review, without pixel comparison.
// Playwright opens the demo city (`?load=fixture:demo-64`) and a showcase of every building kind,
// stage and state (debug spawn on a fresh map), puts the camera at fixed views through
// `__city.setCamera` and saves PNGs to test-results/shots/<set>-<view>.png.
//
// Proto-3 (P3-12): the demo city holds 12 of the 25 placed kinds, so a second showcase spawns all 25 at
// their catalog footprints on a fresh map (`services`); the demo city with its parks underfunded, police
// and fire striking and its plants cut back into a rolling blackout shows the states (`states`, through
// commands and `step` only — the balance is not touched); four views show the maps of P3-12 with their
// legends; the gallery's States section (`gallery.html?zone=states`) shows every marker side by side. Every run also writes
// <set>.shots.json (views, draw calls, quality) and rebuilds test-results/shots/gallery.html, which
// shows all sets side by side — e.g. `--set t18-before` and `--set t18-after`.
//
//   npm run shots                                  # own dev server on port 5298, set "shot"
//   npm run shots -- --set before --quality low
//   npm run shots -- --url http://127.0.0.1:5280   # reuse a running server
//   npm run shots -- --headed                      # real GPU in a browser window (default: SwiftShader)
//   npm run shots -- --only overview,street --width 1920 --height 1080
//   npm run shots -- --gallery                     # only rebuild gallery.html from the sets on disk

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, type Page } from '@playwright/test';
import type { CameraSpec } from '../src/game/debug-api.ts';
import type { MapView, OverlayMode } from '../src/render/overlay-modes.ts';

const OUT_DIR = 'test-results/shots';
const DEFAULT_PORT = 5298;

type Scene = 'demo' | 'kinds' | 'services' | 'states' | 'gallery' | 'gallery-networks';

interface ShotSpec {
  name: string;
  title: string;
  scene: Scene;
  camera: CameraSpec;
  /** A map to show (with the HUD, so its legend is in the picture). */
  overlay?: { mode: OverlayMode; view?: MapView };
  /** Centre the camera on the buildings left dark (the `states` scene). */
  focusDark?: boolean;
}

/** Fixed views. Demo city (64×64): highway on column 31, downtown east of it around y 30, industry and plants north. */
const SHOTS: readonly ShotSpec[] = [
  { name: 'overview', title: 'Whole map (farthest zoom)', scene: 'demo', camera: { x: 32, y: 32, zoom: 999 } },
  { name: 'downtown', title: 'Downtown by the highway', scene: 'demo', camera: { x: 36, y: 31, zoom: 26 } },
  { name: 'industry', title: 'Industry and power plants', scene: 'demo', camera: { x: 34, y: 9, zoom: 20 } },
  { name: 'street', title: 'Residential street (close zoom)', scene: 'demo', camera: { x: 44, y: 34, zoom: 10 } },
  { name: 'edge', title: 'Map edge where the highway leaves', scene: 'demo', camera: { x: 31, y: 2, zoom: 14 } },
  { name: 'map-hazard', title: 'Fire map: flammability and hotspots (P3-12)', scene: 'demo', camera: { x: 32, y: 32, zoom: 999 }, overlay: { mode: 'fire', view: 'hazard' } },
  { name: 'map-fire', title: 'Fire map: fire strength', scene: 'demo', camera: { x: 32, y: 32, zoom: 999 }, overlay: { mode: 'fire', view: 'coverage' } },
  { name: 'map-police', title: 'Police map: police strength', scene: 'demo', camera: { x: 32, y: 32, zoom: 999 }, overlay: { mode: 'police', view: 'coverage' } },
  { name: 'map-crime', title: 'Police map: crime', scene: 'demo', camera: { x: 32, y: 32, zoom: 999 }, overlay: { mode: 'police', view: 'result' } },
  { name: 'map-pollution', title: 'Air pollution on the SC4 scale', scene: 'demo', camera: { x: 32, y: 32, zoom: 999 }, overlay: { mode: 'pollution' } },
  { name: 'kinds', title: 'Every kind, stage and state (debug spawn)', scene: 'kinds', camera: { x: 28, y: 29, zoom: 16 } },
  { name: 'services-civic', title: 'Parks, police, fire, schools, health (all placed kinds, debug spawn)', scene: 'services', camera: { x: 19, y: 47, zoom: 20 } },
  { name: 'services-plants', title: 'Power, water and waste plants smoking (debug spawn)', scene: 'services', camera: { x: 46, y: 49, zoom: 22 } },
  { name: 'states-blackout', title: 'Demo: rolling blackout (dark badges)', scene: 'states', camera: { x: 20, y: 55, zoom: 16 }, focusDark: true },
  { name: 'states-strike', title: 'Demo: police and fire on strike, run-down parks', scene: 'states', camera: { x: 27, y: 35, zoom: 10 } },
  { name: 'states-industry', title: 'Demo: plants cut back but smoking, strikes', scene: 'states', camera: { x: 30, y: 8, zoom: 20 } },
  { name: 'gallery-states', title: 'Gallery: markers, blackout, smoke, run-down parks', scene: 'gallery', camera: {} },
  // Proto-4 (P4-06): the power line by the wind farm, the pipes under the city, water pollution, and the gallery's
  // networks section (line shapes, pipes, wear stages, ruins and craters, the treatment plant).
  { name: 'lines', title: 'Power line and pylons by the wind farm (P4-06)', scene: 'demo', camera: { x: 33, y: 8, zoom: 8 } },
  { name: 'map-underground', title: 'Underground view: pipes, water buildings, what they water', scene: 'demo', camera: { x: 32, y: 32, zoom: 999 }, overlay: { mode: 'underground' } },
  { name: 'map-water-pollution', title: 'Water pollution (signed: cleaned below 0)', scene: 'demo', camera: { x: 32, y: 32, zoom: 999 }, overlay: { mode: 'water_pollution' } },
  { name: 'gallery-networks', title: 'Gallery: power lines, pipes, wear, ruins, treatment plant', scene: 'gallery-networks', camera: {} },
];

/** The gallery page's sections: not the game, no debug API. */
function isGallery(scene: Scene): boolean {
  return scene === 'gallery' || scene === 'gallery-networks';
}

const SCENE_QUERY: Record<Scene, string> = {
  demo: 'load=fixture:demo-64',
  kinds: 'seed=42&size=64',
  services: 'seed=42&size=64',
  states: 'load=fixture:demo-64',
  gallery: '',
  'gallery-networks': '',
};

interface ShotResult {
  name: string;
  title: string;
  file: string;
  camera: CameraSpec;
  drawCalls: number;
  activeMeshes: number;
}

interface ShotSet {
  set: string;
  quality: string;
  width: number;
  height: number;
  takenAt: string;
  shots: ShotResult[];
}

function options() {
  const { values } = parseArgs({
    options: {
      set: { type: 'string', default: 'shot' },
      url: { type: 'string' },
      port: { type: 'string', default: String(DEFAULT_PORT) },
      quality: { type: 'string' },
      only: { type: 'string' },
      width: { type: 'string', default: '1600' },
      height: { type: 'string', default: '1000' },
      headed: { type: 'boolean', default: false },
      gallery: { type: 'boolean', default: false },
    },
  });
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(values.set)) throw new Error(`--set must be a plain name, got "${values.set}"`);
  if (values.quality !== undefined && values.quality !== 'low' && values.quality !== 'high') {
    throw new Error(`--quality must be low or high, got "${values.quality}"`);
  }
  const only = values.only ? new Set(values.only.split(',')) : null;
  return { ...values, only, width: Number(values.width), height: Number(values.height) };
}

/** Starts the Vite dev server of this project, unless `--url` points at a running one. */
async function startServer(url: string | undefined, port: number): Promise<{ url: string; close: () => Promise<void> }> {
  if (url) return { url: url.replace(/\/$/, ''), close: async () => {} };
  const { createServer } = await import('vite');
  const server = await createServer({ server: { port, strictPort: true }, logLevel: 'warn' });
  await server.listen();
  return { url: `http://127.0.0.1:${port}`, close: () => server.close() };
}

/** Roads and debug-spawned buildings for the "kinds" view (seed 42, 64×64; highway on row 39). */
function spawnShowcase(): boolean[] {
  const city = window.__city!;
  const road = (x0: number, y0: number, x1: number, y1: number): boolean => {
    const path = [];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) path.push({ x, y });
    return city.dispatch({ type: 'buildRoad', path }).ok;
  };
  const ok = [road(20, 20, 20, 38), road(21, 25, 36, 25), road(21, 31, 36, 31)];
  let x = 21;
  for (const kind of ['R', 'C', 'I'] as const) {
    for (const level of [1, 2, 3] as const) {
      ok.push(city.debugSpawn({ kind, x, y: 24, stage: level }).ok);
      ok.push(city.debugSpawn({ kind, x, y: 26, stage: level, state: 'abandoned' }).ok);
      ok.push(city.debugSpawn({ kind, x, y: 30, stage: level, state: 'construction' }).ok);
      x++;
    }
  }
  // P5-02: larger lots of higher stages.
  ok.push(city.debugSpawn({ kind: 'R', x: 21, y: 32, w: 2, stage: 6 }).ok);
  ok.push(city.debugSpawn({ kind: 'C', x: 23, y: 32, w: 2, stage: 7 }).ok);
  ok.push(city.debugSpawn({ kind: 'I', x: 25, y: 32, w: 2, stage: 3 }).ok);
  ok.push(city.debugSpawn({ kind: 'C', x: 27, y: 32, w: 2, state: 'construction' }).ok);
  ok.push(city.debugSpawn({ kind: 'R', x: 29, y: 32, w: 2, state: 'abandoned' }).ok);
  ok.push(city.debugSpawn({ kind: 'coal_plant', x: 31, y: 32 }).ok);
  ok.push(city.debugSpawn({ kind: 'water_pump', x: 35, y: 32 }).ok);
  return ok;
}

/**
 * Every placed kind of the catalog at its footprint (P3-12), south of the highway of seed 42 (row 39): parks,
 * a wind turbine and the water works along the first road, police, fire, schools and health under it, then the
 * thermal plants and the waste plants. Debug spawn needs no money; a step lets the network see them.
 */
function spawnServices(): boolean[] {
  const city = window.__city!;
  const road = (x0: number, y0: number, x1: number, y1: number): boolean => {
    const path = [];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) path.push({ x, y });
    return city.dispatch({ type: 'buildRoad', path }).ok;
  };
  const ok = [road(4, 40, 4, 53), road(5, 44, 61, 44), road(5, 52, 40, 52)];
  const at: readonly (readonly [string, number, number])[] = [
    ['lawn', 5, 43], ['park', 6, 43], ['playground', 7, 43], ['square', 8, 43], ['green', 10, 42], ['plaza', 13, 42],
    ['large_park', 16, 41], ['large_plaza', 20, 41], ['wind_turbine', 24, 43], ['water_tower', 27, 43], ['water_pump', 29, 43],
    ['police_post', 5, 45], ['police_station', 7, 45], ['police_headquarters', 11, 45], ['fire_station', 15, 45],
    ['fire_headquarters', 17, 45], ['primary_school', 21, 45], ['secondary_school', 24, 45], ['clinic', 29, 45],
    ['medical_center', 32, 45], ['gas_plant', 37, 45], ['coal_plant', 42, 45], ['oil_plant', 47, 45],
    ['waste_to_energy', 52, 45], ['recycling_center', 57, 45],
  ];
  for (const [kind, x, y] of at) ok.push(city.debugSpawn({ kind: kind as 'R', x, y }).ok);
  city.step(1);
  return ok;
}

/**
 * The demo city in the states of P3-12, by ordinary commands: parks at 50 % (run down), police and fire at 30 %
 * (they strike after the first month close of the demo), the wind turbines at 60 % — short of demand, a rolling
 * blackout (P5-02: the regrown demo city runs on wind, no coal or waste-to-energy plant yet); then two months.
 */
function stateShowcase(): boolean[] {
  const city = window.__city!;
  const state = window.__cityDev!.session.state;
  const turbines = state.buildings.filter((b) => b.kind === 'wind_turbine').map((b) => b.id);
  const ok = [
    city.dispatch({ type: 'setFunding', department: 'parks', level: 50 }).ok,
    city.dispatch({ type: 'setFunding', department: 'police', level: 30 }).ok,
    city.dispatch({ type: 'setFunding', department: 'fire', level: 30 }).ok,
    turbines.length > 0,
    ...turbines.map((id) => city.dispatch({ type: 'setBuildingFunding', id, funding: 60 }).ok),
  ];
  city.step(60);
  const strikes = window.__cityDev!.session.state.economy.strikes;
  ok.push(strikes.police !== null, strikes.fire !== null);
  return ok;
}

async function openScene(page: Page, base: string, scene: Scene, quality: string | undefined): Promise<void> {
  const q = quality ? `&quality=${quality}` : '';
  if (scene === 'gallery' || scene === 'gallery-networks') {
    await page.goto(`${base}/gallery.html?zone=${scene === 'gallery' ? 'states' : 'networks'}`);
    await page.waitForFunction(() => window.__gallery?.ready === true, undefined, { timeout: 60_000 });
    return;
  }
  await page.goto(`${base}/?${SCENE_QUERY[scene]}&speed=0&autosave=0&debug=1${q}`);
  await page.waitForFunction(() => (window.__city?.perf().drawCalls ?? 0) > 0, undefined, { timeout: 60_000 });
  const spawn = scene === 'kinds' ? spawnShowcase : scene === 'services' ? spawnServices : scene === 'states' ? stateShowcase : null;
  if (spawn) {
    const ok = await page.evaluate(spawn);
    if (!ok.every(Boolean)) throw new Error(`${scene}: some steps failed (${ok.map(Number).join('')})`);
  }
  // Clean picture: no HUD, no perf overlay, no cursor highlight (the pointer leaves the canvas).
  await page.mouse.move(0, 0);
  await page.evaluate(() => {
    const ui = document.querySelector<HTMLElement>('#ui');
    if (ui) ui.style.visibility = 'hidden';
    window.__cityDev?.renderer?.perf.setVisible(false);
    document.querySelector('canvas#game')?.dispatchEvent(new PointerEvent('pointerleave'));
  });
}

/** Waits until every chunk is built, growth effects are gone and a few more frames were drawn. */
async function settle(page: Page, scene: Scene): Promise<void> {
  if (!isGallery(scene)) await page.waitForFunction(
    () => {
      const r = window.__cityDev!.renderer!;
      return r.chunks.stats.pending === 0 && r.effects.active === 0;
    },
    undefined,
    { timeout: 60_000, polling: 100 },
  );
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        let frames = 0;
        const tick = (): void => {
          if (++frames >= 4) done();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
}

/** The camera over the middle of the buildings left dark (their badges), else `fallback`. Runs in the page. */
function darkFocus(fallback: CameraSpec): CameraSpec {
  const r = window.__cityDev!.renderer!;
  const state = window.__cityDev!.session.state;
  const dark = r.markers.dark.map((id) => state.buildingIndex.get(id)).filter((b) => b !== undefined);
  if (dark.length === 0) return fallback;
  const x = dark.reduce((s, b) => s + b.x + b.w / 2, 0) / dark.length;
  const y = dark.reduce((s, b) => s + b.y + b.h / 2, 0) / dark.length;
  return { ...fallback, x: Math.round(x), y: Math.round(y) };
}

async function main(): Promise<void> {
  const opts = options();
  mkdirSync(OUT_DIR, { recursive: true });
  if (opts.gallery) {
    writeGallery();
    return;
  }
  const server = await startServer(opts.url, Number(opts.port));
  const browser = await chromium.launch({
    headless: !opts.headed,
    args: opts.headed ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  const results: ShotResult[] = [];
  try {
    const page = await browser.newPage({ viewport: { width: opts.width, height: opts.height } });
    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    page.on('pageerror', (error) => errors.push(error.message));
    let scene: Scene | null = null;
    for (const shot of SHOTS) {
      if (opts.only && !opts.only.has(shot.name)) continue;
      if (shot.scene !== scene) {
        await openScene(page, server.url, shot.scene, opts.quality);
        scene = shot.scene;
      }
      const started = Date.now();
      if (!isGallery(shot.scene)) {
        const camera = shot.focusDark ? await page.evaluate(darkFocus, shot.camera) : shot.camera;
        await page.evaluate((c) => window.__city!.setCamera(c), camera);
        // A map shows with the HUD (its legend); every other view without.
        await page.evaluate((overlay) => {
          window.__city!.setOverlay(overlay?.mode ?? 'none', overlay?.view);
          const ui = document.querySelector<HTMLElement>('#ui');
          if (ui) ui.style.visibility = overlay ? 'visible' : 'hidden';
        }, shot.overlay ?? null);
      }
      await settle(page, shot.scene);
      const file = `${opts.set}-${shot.name}.png`;
      await page.screenshot({ path: join(OUT_DIR, file) });
      const perf = isGallery(shot.scene) ? { drawCalls: 0, activeMeshes: 0 } : await page.evaluate(() => window.__city!.perf());
      results.push({ name: shot.name, title: shot.title, file, camera: shot.camera, drawCalls: perf.drawCalls, activeMeshes: perf.activeMeshes });
      console.log(`${file.padEnd(28)} draw calls ${String(perf.drawCalls).padStart(4)}   ${Date.now() - started} ms`);
    }
    if (errors.length > 0) throw new Error(`console errors:\n${errors.join('\n')}`);
  } finally {
    await browser.close();
    await server.close();
  }
  const set: ShotSet = {
    set: opts.set,
    quality: opts.quality ?? 'default',
    width: opts.width,
    height: opts.height,
    takenAt: new Date().toISOString(),
    shots: results,
  };
  writeFileSync(join(OUT_DIR, `${opts.set}.shots.json`), `${JSON.stringify(set, null, 2)}\n`);
  writeGallery();
}

function writeGallery(): void {
  writeFileSync(join(OUT_DIR, 'gallery.html'), galleryHtml(readSets()));
  console.log(`gallery: ${join(OUT_DIR, 'gallery.html')}`);
}

function readSets(): ShotSet[] {
  return readdirSync(OUT_DIR)
    .filter((f) => f.endsWith('.shots.json'))
    .map((f) => JSON.parse(readFileSync(join(OUT_DIR, f), 'utf8')) as ShotSet)
    .sort((a, b) => a.takenAt.localeCompare(b.takenAt));
}

const escape = (s: string): string => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** One row per view, one column per set (oldest first): before/after at a glance. */
function galleryHtml(sets: readonly ShotSet[]): string {
  const names = SHOTS.map((s) => s.name).filter((n) => sets.some((set) => set.shots.some((s) => s.name === n)));
  const head = sets
    .map((s) => `<th>${escape(s.set)}<small>${escape(s.quality)} · ${s.width}×${s.height} · ${escape(s.takenAt.slice(0, 16))}</small></th>`)
    .join('');
  const rows = names.map((name) => {
    const spec = SHOTS.find((s) => s.name === name)!;
    const cells = sets.map((set) => {
      const shot = set.shots.find((s) => s.name === name);
      if (!shot) return '<td class="none">—</td>';
      return `<td><a href="${escape(shot.file)}"><img src="${escape(shot.file)}" loading="lazy" alt="${escape(set.set)} ${escape(name)}"></a><small>${shot.drawCalls} draw calls</small></td>`;
    });
    return `<tr><th scope="row">${escape(name)}<small>${escape(spec.title)}</small></th>${cells.join('')}</tr>`;
  });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Vibe City shots</title>
<style>
  body { margin: 16px; font: 14px/1.4 system-ui, sans-serif; background: #1d232b; color: #e9eef2; }
  table { border-collapse: collapse; }
  th, td { padding: 6px; vertical-align: top; text-align: left; }
  th small, td small { display: block; font-weight: normal; opacity: 0.65; }
  img { display: block; width: min(46vw, 900px); border-radius: 4px; }
  .none { opacity: 0.4; }
</style>
</head>
<body>
<h1>Vibe City shots</h1>
<table>
<thead><tr><th></th>${head}</tr></thead>
<tbody>
${rows.join('\n')}
</tbody>
</table>
</body>
</html>
`;
}

await main();
