// `npm run perf` (T19, P2-13): frame rate and frame timings of the game in a browser window with a real
// GPU (proto-2 PLAN §7). Playwright opens the stress and demo cities (`?load=fixture:<name>`), runs ten
// seconds per view — farthest, middle and close zoom, panning across the map — ten seconds of the
// farthest view at 3x speed, and (P2-13) the same with the city summary, the services window and the
// inspector open; then one-tile edits (the frame after an edit), a series of funding changes, civic
// builds and demolitions, and a save/load round trip. FPS (average, 1% low), frame times, draw calls,
// GPU/CPU time and chunk rebuilds go to the console with a PASS/FAIL table, and to
// test-results/perf/<label>.json.
//
//   npm run perf                                   # own dev server (port 5297), headed Chromium, 1920×1080
//   npm run perf -- --build                        # static build (vite build + preview), like players get it
//   npm run perf -- --url http://127.0.0.1:5280    # a running server (saves go to its ./saves/, removed after)
//   npm run perf -- --fixtures stress-128 --seconds 5 --quality low
//   npm run perf -- --uncapped                     # no vsync / frame-rate limit: shows the headroom
//   npm run perf -- --dpr 2                        # retina-like render buffer
//   npm run perf -- --headless                     # SwiftShader smoke run: the numbers mean nothing (PLAN §6)
//
// "1% low" is the frame rate of the slowest 1% of frames: 1000 / mean of their intervals.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, type Page } from '@playwright/test';
import { pageInfo, runEdits, runSaveLoad, runSeries, runView, type EditRun, type SaveLoadRun } from './perf-page.ts';
import { checks, printFixture, viewResult, type FixtureResult, type ViewResult, type ViewSpec } from './perf-report.ts';

const OUT_DIR = 'test-results/perf';
const BUILD_DIR = 'test-results/perf-dist';
const DEFAULT_PORT = 5297;
/** `stress-64` is PLAN §6's "built-up 64×64" (~3 000 buildings); `demo-64` the screenshot city. */
const DEFAULT_FIXTURES = 'stress-64,demo-64,stress-128';
const SAVE_SLOT = 'perf-tmp';

const VIEWS: readonly ViewSpec[] = [
  { name: 'overview', zoom: 999, pan: true, speed: 0 },
  { name: 'mid', zoom: 26, pan: true, speed: 0 },
  { name: 'close', zoom: 10, pan: true, speed: 0 },
  { name: 'overview-3x', zoom: 999, pan: false, speed: 3 },
  // P4-09: the Underground view (pipes, water buildings) over the whole city, panning; its switch frame is timed.
  { name: 'underground', zoom: 999, pan: true, speed: 0, overlay: 'underground' },
  // Last: it leaves the panels open (the edits below reload the city).
  { name: 'panels-3x', zoom: 999, pan: false, speed: 3, panels: true },
];

function options() {
  const { values } = parseArgs({
    options: {
      url: { type: 'string' },
      port: { type: 'string', default: String(DEFAULT_PORT) },
      build: { type: 'boolean', default: false },
      fixtures: { type: 'string', default: DEFAULT_FIXTURES },
      views: { type: 'string' },
      seconds: { type: 'string', default: '10' },
      quality: { type: 'string', default: 'high' },
      width: { type: 'string', default: '1920' },
      height: { type: 'string', default: '1080' },
      dpr: { type: 'string', default: '1' },
      label: { type: 'string' },
      channel: { type: 'string' },
      uncapped: { type: 'boolean', default: false },
      headless: { type: 'boolean', default: false },
      'no-edits': { type: 'boolean', default: false },
    },
  });
  if (values.quality !== 'low' && values.quality !== 'high') throw new Error(`--quality must be low or high, got "${values.quality}"`);
  const label = values.label ?? new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
  if (!/^[a-z0-9][a-z0-9_.-]*$/i.test(label)) throw new Error(`--label must be a plain name, got "${label}"`);
  const views = values.views ? new Set(values.views.split(',')) : null;
  return {
    ...values,
    label,
    fixtures: values.fixtures.split(',').filter(Boolean),
    views: VIEWS.filter((v) => !views || views.has(v.name)),
    seconds: Number(values.seconds),
    width: Number(values.width),
    height: Number(values.height),
    dpr: Number(values.dpr),
  };
}

type Options = ReturnType<typeof options>;

interface Server {
  url: string;
  mode: string;
  close: () => Promise<void>;
}

/** Own dev server (saves in test-results), a fresh static build with `vite preview`, or `--url`. */
async function startServer(opts: Options): Promise<Server> {
  if (opts.url) return { url: opts.url.replace(/\/$/, ''), mode: `url ${opts.url}`, close: async () => {} };
  const port = Number(opts.port);
  const vite = await import('vite');
  if (opts.build) {
    const outDir = resolve(BUILD_DIR);
    await vite.build({ logLevel: 'warn', build: { outDir, emptyOutDir: true } });
    const server = await vite.preview({ logLevel: 'warn', build: { outDir }, preview: { port, strictPort: true } });
    return { url: `http://127.0.0.1:${port}`, mode: 'static build', close: () => server.close() };
  }
  process.env.CITY_SAVES_DIR = join(OUT_DIR, 'saves');
  const server = await vite.createServer({ logLevel: 'warn', server: { port, strictPort: true } });
  await server.listen();
  return { url: `http://127.0.0.1:${port}`, mode: 'dev server', close: () => server.close() };
}

/** Opens the game and waits for the first frame with every chunk built; returns ms since navigation. */
async function open(page: Page, url: string): Promise<number> {
  await page.goto(url);
  await page.waitForFunction(
    () => {
      const r = window.__cityDev?.renderer;
      return Boolean(window.__city && r && r.perf.stats().frames > 1 && r.chunks.stats.pending === 0 && document.querySelector('[data-testid="toolbar"]'));
    },
    undefined,
    { timeout: 120_000, polling: 'raf' },
  );
  const ms = await page.evaluate(() => performance.now());
  // Clean picture: the pointer off the canvas (no hover frame), the overlay hidden.
  await page.mouse.move(0, 0);
  await page.evaluate(() => window.__cityDev?.renderer?.perf.setVisible(false));
  return ms;
}

async function main(): Promise<void> {
  const opts = options();
  mkdirSync(OUT_DIR, { recursive: true });
  const server = await startServer(opts);
  const args = opts.headless ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [];
  if (opts.uncapped) args.push('--disable-gpu-vsync', '--disable-frame-rate-limit');
  const browser = await chromium.launch({ headless: opts.headless, args, ...(opts.channel ? { channel: opts.channel } : {}) });
  const results: FixtureResult[] = [];
  let firstScreenMs: number | null = null;
  try {
    const context = await browser.newContext({ viewport: { width: opts.width, height: opts.height }, deviceScaleFactor: opts.dpr });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    page.on('pageerror', (error) => errors.push(error.message));
    const query = `speed=0&autosave=0&debug=1&quality=${opts.quality}`;

    // The first page load of the run: a new 64×64 city, modules fetched (and transformed) for the first time.
    const firstMs = await open(page, `${server.url}/?seed=1&size=64&${query}`);
    if (!opts.url) firstScreenMs = firstMs;
    console.log(`${server.mode}; first screen (new 64×64 city) ${Math.round(firstMs)} ms`);

    for (const name of opts.fixtures) {
      const openMs = await open(page, `${server.url}/?load=fixture:${name}&${query}`);
      const info = await page.evaluate(pageInfo);
      const views: ViewResult[] = [];
      for (const spec of opts.views) {
        const run = await page.evaluate(runView, {
          zoom: spec.zoom,
          seconds: opts.seconds,
          pan: spec.pan,
          speed: spec.speed,
          warmupMs: 1500,
          panels: spec.panels ?? false,
          ...(spec.overlay ? { overlay: spec.overlay } : {}),
        });
        views.push(viewResult(spec, run));
      }
      let edits: EditRun[] = [];
      let series: EditRun[] = [];
      let saveLoad: SaveLoadRun | null = null;
      if (!opts['no-edits']) {
        // A fresh copy of the city: the 3x run above has moved it on.
        await open(page, `${server.url}/?load=fixture:${name}&${query}`);
        await page.evaluate((zoom) => window.__city!.setCamera({ zoom }), 26);
        edits = await page.evaluate(runEdits, { settleMs: 2000 });
        series = await page.evaluate(runSeries, { settleMs: 1500 });
        saveLoad = await page.evaluate(runSaveLoad, SAVE_SLOT);
      }
      const result: FixtureResult = { name, info, openMs, views, edits, series, saveLoad };
      results.push(result);
      printFixture(result);
    }
    if (errors.length > 0) throw new Error(`console errors:\n${errors.join('\n')}`);
    const env = await page.evaluate(pageInfo);
    const table = checks(results, firstScreenMs, opts.quality);
    console.log(`\n${env.gpu}; ${env.canvas.width}×${env.canvas.height} render buffer, quality ${env.quality}${opts.uncapped ? ', uncapped' : ''}${opts.headless ? ', HEADLESS (SwiftShader)' : ''}`);
    console.log('proto-2 PLAN §7 (browser; first-prototype PLAN §6 rows marked)');
    for (const c of table) {
      const verdict = c.pass === null ? ' n/a' : c.pass ? 'PASS' : 'FAIL';
      console.log(`  ${verdict}  ${c.metric.padEnd(62)} ${c.budget.padEnd(26)} ${c.actual}`);
    }
    const report = {
      label: opts.label,
      takenAt: new Date().toISOString(),
      mode: server.mode,
      headless: opts.headless,
      uncapped: opts.uncapped,
      seconds: opts.seconds,
      env,
      firstScreenMs,
      fixtures: results,
      checks: table,
    };
    const file = join(OUT_DIR, `${opts.label}.json`);
    writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`report: ${file}`);
  } finally {
    await browser.close();
    await server.close();
  }
}

await main();
