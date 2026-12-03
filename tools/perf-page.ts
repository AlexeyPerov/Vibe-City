// In-page parts of `npm run perf` (tools/perf.ts, T19). Every exported function is handed to
// `page.evaluate`, so it must be self-contained: no imports or module-level helpers at run time
// (types are fine — they are erased).

import type { PerfStats } from '../src/render/perf.ts';

export interface ViewOptions {
  /** Tiles across the screen height (clamped by the camera; 999 = farthest). */
  zoom: number;
  seconds: number;
  /** Pan along a Lissajous path over the map during the run. */
  pan: boolean;
  /** Game speed during the run (0 = paused, 3 = fastest). */
  speed: 0 | 1 | 2 | 3;
  warmupMs: number;
  /**
   * P2-13: the city summary panel and the services window open and a home inspected during the run —
   * the HUD's costliest snapshots (service allocation, ranking, inspector). Left open: reload after.
   */
  panels?: boolean;
  /** P4-09: a map on during the run (the Underground view with its pipes); its switch frame is timed. */
  overlay?: string;
}

export interface PerfSample {
  drawCalls: number;
  activeMeshes: number;
  gpuMs: number | null;
  cpuMs: number;
}

export interface ViewRun {
  /** Zoom the camera actually took. */
  zoom: number;
  /** requestAnimationFrame intervals, ms. */
  intervals: number[];
  /** `__city.perf()` every 500 ms. */
  samples: PerfSample[];
  /** At the end of the run. */
  perf: PerfStats;
  ticks: number;
  chunksRebuilt: number;
  /** Shadow map draws during the run (on demand: camera moves, rebuilt chunks, decor changes). */
  shadowRenders: number;
  /** With `overlay`: ms from switching the map on to the end of the first frame that shows it. */
  switchMs: number | null;
}

/** Measures `seconds` of frames at one zoom, optionally panning and with the clock running. */
export async function runView(o: ViewOptions): Promise<ViewRun> {
  const city = window.__city!;
  const dev = window.__cityDev!;
  const chunks = dev.renderer!.chunks;
  const { width, height } = dev.session.state.world;
  const frame = (): Promise<number> => new Promise((done) => requestAnimationFrame(done));
  city.setSpeed(0);
  city.setCamera({ x: width / 2, y: height / 2, zoom: o.zoom });
  const zoom = city.view().zoom;
  if (o.panels) {
    const click = (id: string): void => {
      const el = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
      if (!el) throw new Error(`perf: no [data-testid="${id}"]`);
      el.click();
    };
    click('open-issues');
    click('open-services');
    const state = dev.session.state;
    const home = state.buildings
      .filter((b) => b.kind === 'R' && b.state === 'active')
      .sort((a, b) => Math.hypot(a.x - width / 2, a.y - height / 2) - Math.hypot(b.x - width / 2, b.y - height / 2))[0];
    if (home) dev.session.selectTile({ x: home.x, y: home.y });
  }
  let switchMs: number | null = null;
  if (o.overlay) {
    // The switch the player makes (P4-09, PLAN proto-4 §8: ≤ 100 ms): from the call to the end of the next frame.
    await frame();
    const t0 = performance.now();
    city.setOverlay(o.overlay as Parameters<typeof city.setOverlay>[0]);
    await frame();
    await frame();
    switchMs = performance.now() - t0;
  }
  const w0 = await frame();
  let last = w0;
  while (last - w0 < o.warmupMs) last = await frame();

  city.setSpeed(o.speed);
  const tick0 = dev.session.state.tick;
  const rebuilt0 = chunks.stats.rebuiltTotal;
  const shadows0 = dev.renderer!.lighting.shadowRenders;
  const start = last;
  const length = o.seconds * 1000;
  const intervals: number[] = [];
  const samples: PerfSample[] = [];
  let nextSample = start + 500;
  while (last - start < length) {
    const now = await frame();
    intervals.push(now - last);
    last = now;
    if (o.pan) {
      // One loop over the map: across in x, twice up and down in y.
      const p = (2 * Math.PI * (now - start)) / length;
      city.setCamera({ x: width * (0.5 + 0.42 * Math.sin(p)), y: height * (0.5 + 0.42 * Math.sin(2 * p)) });
    }
    if (now >= nextSample) {
      nextSample += 500;
      const s = city.perf();
      samples.push({ drawCalls: s.drawCalls, activeMeshes: s.activeMeshes, gpuMs: s.gpuMs, cpuMs: s.cpuMs });
    }
  }
  city.setSpeed(0);
  if (o.overlay) city.setOverlay('none');
  return {
    zoom,
    intervals,
    samples,
    perf: city.perf(),
    ticks: dev.session.state.tick - tick0,
    chunksRebuilt: chunks.stats.rebuiltTotal - rebuilt0,
    shadowRenders: dev.renderer!.lighting.shadowRenders - shadows0,
    switchMs,
  };
}

export interface EditRun {
  name: string;
  /** What was edited (tile) and whether the command applied. */
  tile: { x: number; y: number } | null;
  ok: boolean;
  /** `dispatch` itself: validation, the edit and derived layers (roads, power, water). */
  dispatchMs: number;
  /** Longest requestAnimationFrame interval from the edit through the next `settleMs`. */
  frameMsMax: number;
  /** Median interval over the same frames (the display's frame time). */
  frameMsMedian: number;
  /** Longest frame of our work over the 500 ms after the edit (`perf().cpuMsMax`): chunk rebuilds, render. */
  cpuMsMax: number;
  chunksRebuilt: number;
}

/**
 * One-tile edits on a paused city, each made inside a frame like an input handler would, then
 * `settleMs` of frames: bulldozing buildings (1×1 and 2×2) and a street, a new road tile, zoning and
 * a water pump. Targets are the candidates nearest to the map centre.
 */
export async function runEdits(o: { settleMs: number }): Promise<EditRun[]> {
  const city = window.__city!;
  const dev = window.__cityDev!;
  const state = dev.session.state;
  const { world } = state;
  const { width, height } = world;
  const frame = (): Promise<number> => new Promise((done) => requestAnimationFrame(done));
  const cx = width / 2;
  const cy = height / 2;
  const near = <T extends { x: number; y: number }>(items: T[]): T[] =>
    items.sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy));
  const free = (i: number): boolean => world.road[i] === 0 && world.building[i] === 0;
  const roadNear = (x: number, y: number): boolean =>
    [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => {
      const nx = x + dx!;
      const ny = y + dy!;
      return nx >= 0 && ny >= 0 && nx < width && ny < height && world.road[ny * width + nx] === 1;
    });
  const tiles: { x: number; y: number; i: number }[] = [];
  for (let i = 0; i < world.road.length; i++) tiles.push({ x: i % width, y: Math.floor(i / width), i });

  const small = near(state.buildings.filter((b) => b.w === 1 && (b.kind === 'R' || b.kind === 'C') && b.state === 'active'));
  // R/C/I merged 2×2 only: a 2×2 plant or civic building is not a `big` zone building (P2-00).
  const big = near(state.buildings.filter((b) => b.w === 2 && (b.kind === 'R' || b.kind === 'C' || b.kind === 'I')));
  const straight = near(tiles.filter((t) => world.road[t.i] === 1 && (world.roadMask[t.i] === 5 || world.roadMask[t.i] === 10)));
  const besideRoad = near(tiles.filter((t) => free(t.i) && roadNear(t.x, t.y)));
  const unzoned = besideRoad.filter((t) => world.zone[t.i] === 0);
  const pumpLot = besideRoad.filter((t) => world.access[t.i] === 1);

  type Edit = { name: string; tile: { x: number; y: number } | undefined; cmd: (t: { x: number; y: number }) => Parameters<typeof city.dispatch>[0] };
  const bulldoze = (t: { x: number; y: number }) => ({ type: 'bulldoze' as const, rect: { x: t.x, y: t.y, w: 1, h: 1 } });
  const edits: Edit[] = [
    { name: 'bulldoze building', tile: small[0], cmd: bulldoze },
    { name: 'bulldoze building', tile: small[small.length >> 1], cmd: bulldoze },
    { name: 'bulldoze 2×2', tile: big[0], cmd: bulldoze },
    { name: 'bulldoze street', tile: straight[0], cmd: bulldoze },
    { name: 'build road tile', tile: besideRoad[0], cmd: (t) => ({ type: 'buildRoad', path: [t] }) },
    { name: 'zone tile', tile: unzoned[0], cmd: (t) => ({ type: 'zone', rect: { x: t.x, y: t.y, w: 1, h: 1 }, zone: 'R' }) },
    { name: 'water pump', tile: pumpLot[3] ?? pumpLot[0], cmd: (t) => ({ type: 'placeBuilding', kind: 'water_pump', x: t.x, y: t.y }) },
  ];

  city.setSpeed(0);
  const runs: EditRun[] = [];
  for (const edit of edits) {
    const tile = edit.tile ? { x: edit.tile.x, y: edit.tile.y } : null;
    // Let the previous edit's rebuilds finish and the 2 s perf window forget them.
    let last = await frame();
    const quiet = last;
    while (last - quiet < 2200 || dev.renderer!.chunks.stats.pending > 0) last = await frame();
    const rebuilt0 = dev.renderer!.chunks.stats.rebuiltTotal;
    let ok = false;
    let dispatchMs = 0;
    last = await new Promise<number>((done) =>
      requestAnimationFrame((now) => {
        if (tile) {
          const t0 = performance.now();
          ok = city.dispatch(edit.cmd(tile)).ok;
          dispatchMs = performance.now() - t0;
        }
        done(now);
      }),
    );
    const start = last;
    const intervals: number[] = [];
    let cpuMsMax = 0;
    while (last - start < o.settleMs) {
      const now = await frame();
      intervals.push(now - last);
      last = now;
      // The perf window is 2 s: read it while the edit's frames are in it (the 2.2 s before were quiet).
      if (cpuMsMax === 0 && now - start >= 500) cpuMsMax = city.perf().cpuMsMax;
    }
    const sorted = [...intervals].sort((a, b) => a - b);
    runs.push({
      name: edit.name,
      tile,
      ok,
      dispatchMs,
      frameMsMax: sorted.at(-1) ?? 0,
      frameMsMedian: sorted[sorted.length >> 1] ?? 0,
      cpuMsMax,
      chunksRebuilt: dev.renderer!.chunks.stats.rebuiltTotal - rebuilt0,
    });
  }
  return runs;
}

/**
 * P2-13: a series on a paused city — every department's funding moved and back, a park, a police
 * station and a school built, a service building and a 2×2 bulldozed — each inside a frame like an
 * input handler, then `settleMs` of frames. A funding change must rebuild no chunk (P2-08, P2-D23).
 */
export async function runSeries(o: { settleMs: number }): Promise<EditRun[]> {
  const city = window.__city!;
  const dev = window.__cityDev!;
  const session = dev.session;
  const frame = (): Promise<number> => new Promise((done) => requestAnimationFrame(done));
  const { width, height } = session.state.world;
  type Cmd = Parameters<typeof city.dispatch>[0];
  const near = (x: number, y: number): number => Math.hypot(x - width / 2, y - height / 2);
  /** The free place nearest the centre where `make` passes validation (searched on the city as it is now). */
  const placeFor = (make: (x: number, y: number) => Cmd): { tile: { x: number; y: number }; cmd: Cmd } | null => {
    const tiles: { x: number; y: number }[] = [];
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) tiles.push({ x, y });
    tiles.sort((a, b) => near(a.x, a.y) - near(b.x, b.y));
    for (const t of tiles) {
      const cmd = make(t.x, t.y);
      if (session.preview(cmd).ok) return { tile: t, cmd };
    }
    return null;
  };
  const steps: { name: string; pick: () => { tile: { x: number; y: number } | null; cmd: Cmd } | null }[] = [];
  const departments = ['police', 'fire', 'education', 'health', 'parks', 'waste'] as const;
  for (const department of departments) {
    steps.push({ name: `funding ${department} 50`, pick: () => ({ tile: null, cmd: { type: 'setFunding', department, level: 50 } }) });
  }
  for (const department of departments) {
    steps.push({ name: `funding ${department} 100`, pick: () => ({ tile: null, cmd: { type: 'setFunding', department, level: 100 } }) });
  }
  steps.push({ name: 'funding education 0', pick: () => ({ tile: null, cmd: { type: 'setFunding', department: 'education', level: 0 } }) });
  steps.push({ name: 'funding education 100', pick: () => ({ tile: null, cmd: { type: 'setFunding', department: 'education', level: 100 } }) });
  const place = (kind: 'park' | 'police_station' | 'primary_school') => () => placeFor((x, y) => ({ type: 'placeBuilding', kind, x, y }));
  steps.push({ name: 'build park', pick: place('park') });
  steps.push({ name: 'build police station', pick: place('police_station') });
  steps.push({ name: 'build school', pick: place('primary_school') });
  const bulldozeOf = (pred: (b: (typeof session.state.buildings)[number]) => boolean) => () => {
    const b = session.state.buildings.filter(pred).sort((p, q) => near(p.x, p.y) - near(q.x, q.y))[0];
    return b ? { tile: { x: b.x, y: b.y }, cmd: { type: 'bulldoze', rect: { x: b.x, y: b.y, w: 1, h: 1 } } as Cmd } : null;
  };
  steps.push({ name: 'bulldoze fire station', pick: bulldozeOf((b) => b.kind === 'fire_station' && b.state === 'active') });
  steps.push({ name: 'bulldoze clinic', pick: bulldozeOf((b) => b.kind === 'clinic' && b.state === 'active') });
  steps.push({ name: 'bulldoze 2×2 home', pick: bulldozeOf((b) => b.kind === 'R' && b.w === 2) });

  city.setSpeed(0);
  const runs: EditRun[] = [];
  for (const step of steps) {
    let last = await frame();
    const quiet = last;
    while (last - quiet < 2200 || dev.renderer!.chunks.stats.pending > 0) last = await frame();
    const picked = step.pick();
    const rebuilt0 = dev.renderer!.chunks.stats.rebuiltTotal;
    let ok = false;
    let dispatchMs = 0;
    last = await new Promise<number>((done) =>
      requestAnimationFrame((now) => {
        if (picked) {
          const t0 = performance.now();
          ok = city.dispatch(picked.cmd).ok;
          dispatchMs = performance.now() - t0;
        }
        done(now);
      }),
    );
    const start = last;
    const intervals: number[] = [];
    let cpuMsMax = 0;
    while (last - start < o.settleMs) {
      const now = await frame();
      intervals.push(now - last);
      last = now;
      if (cpuMsMax === 0 && now - start >= 500) cpuMsMax = city.perf().cpuMsMax;
    }
    const sorted = [...intervals].sort((a, b) => a - b);
    runs.push({
      name: step.name,
      tile: picked?.tile ?? null,
      ok,
      dispatchMs,
      frameMsMax: sorted.at(-1) ?? 0,
      frameMsMedian: sorted[sorted.length >> 1] ?? 0,
      cpuMsMax,
      chunksRebuilt: dev.renderer!.chunks.stats.rebuiltTotal - rebuilt0,
    });
  }
  return runs;
}

export interface SaveLoadRun {
  saveMs: number;
  /** `__city.load` until the promise settles: fetch or IndexedDB, parse, checks, `replaceState`. */
  loadMs: number;
  /** Load plus the full rebuild of the scene until the next frame is drawn. */
  loadAndDrawMs: number;
  bytes: number;
}

/** Saves the city to a scratch slot, loads it back (timed, with the rebuild), deletes the slot. */
export async function runSaveLoad(slot: string): Promise<SaveLoadRun> {
  const city = window.__city!;
  const dev = window.__cityDev!;
  const frame = (): Promise<number> => new Promise((done) => requestAnimationFrame(done));
  city.setSpeed(0);
  await frame();
  const t0 = performance.now();
  await city.save(slot);
  const saveMs = performance.now() - t0;
  const meta = (await city.listSaves()).find((s) => s.name === slot);
  await frame();
  const t1 = performance.now();
  await city.load(slot);
  const loadMs = performance.now() - t1;
  // The full rebuild runs in the next frame's chunk update; the frame after it is on screen.
  while (dev.renderer!.chunks.stats.pending > 0) await frame();
  await frame();
  await frame();
  const loadAndDrawMs = performance.now() - t1;
  await city.removeSave(slot);
  return { saveMs, loadMs, loadAndDrawMs, bytes: meta?.bytes ?? 0 };
}

export interface PageInfo {
  userAgent: string;
  gpu: string;
  viewport: { width: number; height: number; dpr: number };
  /** Render buffer size. */
  canvas: { width: number; height: number };
  quality: string;
  buildings: number;
  mapSize: number;
  decorInstances: number;
}

export function pageInfo(): PageInfo {
  const dev = window.__cityDev!;
  const r = dev.renderer!;
  const info = r.engine.getGlInfo();
  return {
    userAgent: navigator.userAgent,
    gpu: `${info.vendor} / ${info.renderer}`,
    viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
    canvas: { width: r.engine.getRenderWidth(), height: r.engine.getRenderHeight() },
    quality: r.graphics.quality,
    buildings: dev.session.state.buildings.length,
    mapSize: dev.session.state.world.width,
    decorInstances: r.decor.store.instanceCount,
  };
}
