// `npm run shots` (T18): screenshots of the game for visual review, without pixel comparison.
// Playwright opens the demo city (`?load=fixture:demo-64`) and a showcase of every building kind,
// stage and state (debug spawn on a fresh map), puts the camera at fixed views through
// `__city.setCamera` and saves PNGs to test-results/shots/<set>-<view>.png. Every run also writes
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

const OUT_DIR = 'test-results/shots';
const DEFAULT_PORT = 5298;

type Scene = 'demo' | 'kinds';

interface ShotSpec {
  name: string;
  title: string;
  scene: Scene;
  camera: CameraSpec;
}

/** Fixed views. Demo city (64×64): highway on column 31, downtown east of it around y 30, industry and plants north. */
const SHOTS: readonly ShotSpec[] = [
  { name: 'overview', title: 'Whole map (farthest zoom)', scene: 'demo', camera: { x: 32, y: 32, zoom: 999 } },
  { name: 'downtown', title: 'Downtown by the highway', scene: 'demo', camera: { x: 36, y: 31, zoom: 26 } },
  { name: 'industry', title: 'Industry and power plants', scene: 'demo', camera: { x: 34, y: 9, zoom: 20 } },
  { name: 'street', title: 'Residential street (close zoom)', scene: 'demo', camera: { x: 44, y: 34, zoom: 10 } },
  { name: 'edge', title: 'Map edge where the highway leaves', scene: 'demo', camera: { x: 31, y: 2, zoom: 14 } },
  { name: 'kinds', title: 'Every kind, stage and state (debug spawn)', scene: 'kinds', camera: { x: 28, y: 29, zoom: 16 } },
];

const SCENE_QUERY: Record<Scene, string> = {
  demo: 'load=fixture:demo-64',
  kinds: 'seed=42&size=64',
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
      ok.push(city.debugSpawn({ kind, x, y: 24, level }).ok);
      ok.push(city.debugSpawn({ kind, x, y: 26, level, state: 'abandoned' }).ok);
      ok.push(city.debugSpawn({ kind, x, y: 30, level, state: 'construction' }).ok);
      x++;
    }
  }
  ok.push(city.debugSpawn({ kind: 'R', x: 21, y: 32, w: 2 }).ok);
  ok.push(city.debugSpawn({ kind: 'C', x: 23, y: 32, w: 2 }).ok);
  ok.push(city.debugSpawn({ kind: 'I', x: 25, y: 32, w: 2 }).ok);
  ok.push(city.debugSpawn({ kind: 'C', x: 27, y: 32, w: 2, state: 'construction' }).ok);
  ok.push(city.debugSpawn({ kind: 'R', x: 29, y: 32, w: 2, state: 'abandoned' }).ok);
  ok.push(city.debugSpawn({ kind: 'power_plant', x: 31, y: 32 }).ok);
  ok.push(city.debugSpawn({ kind: 'water_pump', x: 33, y: 32 }).ok);
  return ok;
}

async function openScene(page: Page, base: string, scene: Scene, quality: string | undefined): Promise<void> {
  const q = quality ? `&quality=${quality}` : '';
  await page.goto(`${base}/?${SCENE_QUERY[scene]}&speed=0&autosave=0&debug=1${q}`);
  await page.waitForFunction(() => (window.__city?.perf().drawCalls ?? 0) > 0, undefined, { timeout: 60_000 });
  if (scene === 'kinds') {
    const ok = await page.evaluate(spawnShowcase);
    if (!ok.every(Boolean)) throw new Error(`showcase: some spawns failed (${ok.map(Number).join('')})`);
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
async function settle(page: Page): Promise<void> {
  await page.waitForFunction(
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
      await page.evaluate((camera) => window.__city!.setCamera(camera), shot.camera);
      await settle(page);
      const file = `${opts.set}-${shot.name}.png`;
      await page.screenshot({ path: join(OUT_DIR, file) });
      const perf = await page.evaluate(() => window.__city!.perf());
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
<title>City Builder shots</title>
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
<h1>City Builder shots</h1>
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
