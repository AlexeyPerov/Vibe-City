// Results of `npm run perf` (tools/perf.ts, T19): per-view statistics from the in-page runs, the
// console table and the PASS/FAIL rows of PLAN §6 that a browser run can check.

import type { EditRun, PageInfo, SaveLoadRun, ViewRun } from './perf-page.ts';

export interface ViewSpec {
  name: string;
  zoom: number;
  pan: boolean;
  speed: 0 | 3;
  /** The summary, the services window and the inspector open during the run (P2-13). */
  panels?: boolean;
  /** A map on during the run (P4-09: `underground`, pipes and water buildings over the city). */
  overlay?: string;
}

export interface ViewResult {
  name: string;
  zoom: number;
  speed: number;
  frames: number;
  fps: number;
  fps1Low: number;
  frameMs: { avg: number; p99: number; max: number };
  drawCalls: { min: number; max: number };
  activeMeshes: number;
  gpuMs: number | null;
  cpuMs: number;
  cpuMsMax: number;
  ticks: number;
  chunksRebuilt: number;
  shadowRenders: number;
  buildingChunkMs: { avg: number; max: number };
  /** P4-09: the map switched on for the run, ms to its first frame (`null` without one). */
  switchMs: number | null;
}

export interface FixtureResult {
  name: string;
  info: PageInfo;
  /** Navigation to the first frame with every chunk built. */
  openMs: number;
  views: ViewResult[];
  edits: EditRun[];
  /** Funding changes, civic builds and demolitions (P2-13). */
  series: EditRun[];
  saveLoad: SaveLoadRun | null;
}

export interface Check {
  metric: string;
  budget: string;
  actual: string;
  pass: boolean | null;
}

const mean = (xs: readonly number[]): number => (xs.length > 0 ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

export function viewResult(spec: ViewSpec, run: ViewRun): ViewResult {
  const sorted = [...run.intervals].sort((a, b) => a - b);
  const total = run.intervals.reduce((a, b) => a + b, 0);
  const worst = sorted.slice(-Math.max(1, Math.round(sorted.length / 100)));
  const gpu = run.samples.map((s) => s.gpuMs).filter((g): g is number => g !== null);
  const draws = run.samples.map((s) => s.drawCalls);
  return {
    name: spec.name,
    zoom: Math.round(run.zoom * 10) / 10,
    speed: spec.speed,
    frames: run.intervals.length,
    fps: total > 0 ? (run.intervals.length * 1000) / total : 0,
    fps1Low: 1000 / mean(worst),
    frameMs: { avg: total / Math.max(1, run.intervals.length), p99: sorted[Math.floor(sorted.length * 0.99)] ?? 0, max: sorted.at(-1) ?? 0 },
    drawCalls: { min: Math.min(...draws), max: Math.max(...draws) },
    activeMeshes: Math.max(...run.samples.map((s) => s.activeMeshes)),
    gpuMs: gpu.length > 0 ? mean(gpu) : null,
    cpuMs: mean(run.samples.map((s) => s.cpuMs)),
    cpuMsMax: run.perf.cpuMsMax,
    ticks: run.ticks,
    chunksRebuilt: run.chunksRebuilt,
    shadowRenders: run.shadowRenders,
    buildingChunkMs: { avg: run.perf.buildingChunkMs, max: run.perf.buildingChunkMsMax },
    switchMs: run.switchMs,
  };
}

const f1 = (n: number): string => n.toFixed(1);

export function printFixture(r: FixtureResult): void {
  const { info } = r;
  console.log(`\n${r.name}: ${info.mapSize}×${info.mapSize}, ${info.buildings} buildings, ${info.decorInstances} decor instances; opened in ${Math.round(r.openMs)} ms`);
  console.log('  view          zoom   FPS  1%low  frame avg/p99/max ms   draws  GPU ms  CPU avg/max ms  ticks  chunks shadows  bchunk avg/max');
  for (const v of r.views) {
    console.log(
      `  ${v.name.padEnd(12)} ${String(v.zoom).padStart(5)} ${f1(v.fps).padStart(5)} ${f1(v.fps1Low).padStart(6)}  ` +
        `${`${f1(v.frameMs.avg)}/${f1(v.frameMs.p99)}/${f1(v.frameMs.max)}`.padEnd(20)} ` +
        `${(v.drawCalls.min === v.drawCalls.max ? String(v.drawCalls.max) : `${v.drawCalls.min}-${v.drawCalls.max}`).padStart(6)} ` +
        `${(v.gpuMs === null ? 'n/a' : v.gpuMs.toFixed(2)).padStart(7)}  ${`${v.cpuMs.toFixed(2)}/${f1(v.cpuMsMax)}`.padStart(14)} ` +
        `${String(v.ticks).padStart(6)} ${String(v.chunksRebuilt).padStart(7)} ${String(v.shadowRenders).padStart(7)}  ${v.buildingChunkMs.avg.toFixed(2)}/${v.buildingChunkMs.max.toFixed(2)}` +
        (v.switchMs === null ? '' : `  switch ${f1(v.switchMs)} ms`),
    );
  }
  for (const e of [...r.edits, ...r.series]) {
    const where = e.tile ? `(${e.tile.x}, ${e.tile.y})` : e.name.startsWith('funding') ? '' : '(no target)';
    console.log(
      `  edit ${e.name.padEnd(18)} ${where.padEnd(10)} ${e.ok ? 'ok ' : 'NO '} dispatch ${e.dispatchMs.toFixed(2)} ms, ` +
        `frame max ${f1(e.frameMsMax)} (median ${f1(e.frameMsMedian)}), CPU max ${f1(e.cpuMsMax)} ms, ${e.chunksRebuilt} chunks`,
    );
  }
  if (r.saveLoad) {
    const s = r.saveLoad;
    console.log(`  save ${Math.round(s.saveMs)} ms, load ${Math.round(s.loadMs)} ms, load + first frame ${Math.round(s.loadAndDrawMs)} ms${s.bytes ? `, ${Math.round(s.bytes / 1024)} KB` : ''}`);
  }
}

/** Worst FPS over the views of a city (the panels view included). */
function worstView(r: FixtureResult | undefined): ViewResult | null {
  return r?.views.reduce<ViewResult | null>((w, v) => (!w || v.fps < w.fps ? v : w), null) ?? null;
}

/**
 * Rows a browser run can check: proto-2 PLAN §7 (≥ 50 FPS on 64×64, ≥ 30 on 128×128 at 1920×1080 High,
 * worst view), the funding rule of P2-08/P2-13, and the first prototype's PLAN §6 rows that still apply
 * (draw calls, the frame after an edit, save/load, first screen). `null`: not measured in this run.
 */
export function checks(results: readonly FixtureResult[], firstScreenMs: number | null, quality: string): Check[] {
  const out: Check[] = [];
  const small = results.filter((r) => r.info.mapSize === 64);
  const built = small.find((r) => r.name === 'stress-64') ?? small[0];
  const worst64 = worstView(built);
  out.push({
    metric: `FPS, built-up 64×64, worst view (${built?.name ?? '—'}: ${worst64?.name ?? '—'})`,
    budget: '≥ 50',
    actual: worst64 ? `${f1(worst64.fps)} (1% low ${f1(worst64.fps1Low)})` : '—',
    pass: worst64 ? worst64.fps >= 50 : null,
  });
  const stress = results.find((r) => r.info.mapSize === 128);
  const worst128 = worstView(stress);
  out.push({
    metric: `FPS, stress 128×128, worst view (${worst128?.name ?? '—'})`,
    budget: '≥ 30',
    actual: worst128 ? `${f1(worst128.fps)} (1% low ${f1(worst128.fps1Low)})` : '—',
    pass: worst128 ? worst128.fps >= 30 : null,
  });
  // P4-09 (PLAN proto-4 §8): the frame that switches the Underground view on, every city.
  const switches = results.flatMap((r) => r.views.filter((v) => v.switchMs !== null).map((v) => v.switchMs!));
  out.push({
    metric: 'Switch to the Underground view (first frame), all cities',
    budget: '≤ 100 ms',
    actual: switches.length > 0 ? `${f1(Math.max(...switches))} ms max over ${switches.length}` : '—',
    pass: switches.length > 0 ? Math.max(...switches) <= 100 : null,
  });
  const funding = results.flatMap((r) => r.series.filter((e) => e.ok && e.name.startsWith('funding')));
  out.push({
    metric: 'Funding change rebuilds no chunk (all cities)',
    budget: '0 chunks',
    actual: funding.length > 0 ? `${Math.max(...funding.map((e) => e.chunksRebuilt))} chunks max over ${funding.length} changes` : '—',
    pass: funding.length > 0 ? funding.every((e) => e.chunksRebuilt === 0) : null,
  });
  const draws = small.flatMap((r) => r.views.map((v) => v.drawCalls.max));
  out.push({
    metric: `Draw calls, 64×64, ${quality === 'high' ? 'with shadows' : 'quality low (no shadows!)'} (T19 §6)`,
    budget: '≤ 150',
    actual: draws.length > 0 ? String(Math.max(...draws)) : '—',
    pass: draws.length > 0 ? Math.max(...draws) <= 150 : null,
  });
  const edits = small.flatMap((r) => r.edits.filter((e) => e.ok));
  const editWork = edits.map((e) => e.dispatchMs + e.cpuMsMax);
  const hitch = edits.some((e) => e.frameMsMax > Math.max(e.frameMsMedian, 1000 / 60) * 1.5);
  out.push({
    metric: 'Frame after a one-tile edit, 64×64 (dispatch + CPU max) (T19 §6)',
    budget: '≤ 16 ms, no dropped frame',
    actual: edits.length > 0 ? `${f1(Math.max(...editWork))} ms, frame max ${f1(Math.max(...edits.map((e) => e.frameMsMax)))} ms` : '—',
    pass: edits.length > 0 ? Math.max(...editWork) <= 16 && !hitch : null,
  });
  const saves = small.map((r) => r.saveLoad).filter((s): s is SaveLoadRun => s !== null);
  out.push({
    metric: 'Save and load 64×64 (load: until the city is drawn)',
    budget: '≤ 200 ms each',
    actual: saves.length > 0 ? `save ${Math.round(Math.max(...saves.map((s) => s.saveMs)))}, load ${Math.round(Math.max(...saves.map((s) => s.loadAndDrawMs)))} ms` : '—',
    pass: saves.length > 0 ? saves.every((s) => s.saveMs <= 200 && s.loadAndDrawMs <= 200) : null,
  });
  out.push({
    metric: 'First screen (new city, first page load on a fresh server) (T19 §6)',
    budget: '≤ 3 000 ms',
    actual: firstScreenMs === null ? '—' : `${Math.round(firstScreenMs)} ms`,
    pass: firstScreenMs === null ? null : firstScreenMs <= 3000,
  });
  return out;
}
