// Building gallery (gallery.html): every procedural building key on one page for visual review —
// growing buildings by stage on the lot sizes they take (P5-02), farms, utilities, civic buildings and parks at their catalog footprints (proto-3) — plus the decor
// section (zone filter "Decor", T10), the waste section ("Waste", P2-08, with the waste plants) and the
// states section ("States", P3-12: markers and the strike, the blackout, smoke, run-down parks) and the networks section
// ("Networks", P4-06: power lines, pipes on the Underground view, wear, ruins and craters, the treatment plant).

import { Engine } from '@babylonjs/core/Engines/engine';
import { Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import { Scene } from '@babylonjs/core/scene';
import { describeBuilding, triangleBudget, type BuildingKind } from '../procgen/buildings/index.ts';
import { MeshBuilder, triangleCount, type Rgb } from '../procgen/mesh-data.ts';
import { hex } from '../procgen/palette.ts';
import { createLighting } from '../render/lighting.ts';
import { vertexColorMaterial } from '../render/materials.ts';
import { toMesh } from '../render/mesh-convert.ts';
import { createCamera } from './camera.ts';
import { bindControls } from './controls.ts';
import { buildDecorScene } from './decor.ts';
import { decorViewPoints, layoutDecor } from './decor-layout.ts';
import { LabelLayer } from './labels.ts';
import { layoutBounds, layoutGallery, type GalleryLayout, type GalleryOptions } from './layout.ts';
import { buildStatesScene, type StatesScene } from './states.ts';
import { layoutStates, statesViewPoints } from './states-layout.ts';
import { buildWasteScene } from './waste.ts';
import { buildNetworksScene } from './networks.ts';
import { layoutNetworks, networksViewPoints } from './networks-layout.ts';
import { layoutWaste, partsHeight, wasteViewPoints } from './waste-layout.ts';

/** Read by e2e tests and screenshot scripts. */
export interface GalleryDebug {
  ready: boolean;
  buildings: number;
  /** Decor thin instances on screen (decor section only). */
  decor: number;
  triangles: number;
  overBudget: number;
}

declare global {
  interface Window {
    __gallery?: GalleryDebug;
  }
}

const GRASS = hex(0x86b85f);
const SIDEWALK = hex(0xc9c6bf);
// Zone tints as in the game (GAME_DESIGN §13): R green, C blue, I amber; placed buildings neutral.
const SERVICE = hex(0xb8b6ae);
const ZONE_TINT: Partial<Record<BuildingKind, Rgb>> = { R: hex(0x9fd27a), C: hex(0x8fc3dc), I: hex(0xd9bd78) };

function tint(kind: BuildingKind): Rgb {
  return ZONE_TINT[kind] ?? SERVICE;
}

function required<T extends Element>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`gallery.html is missing ${selector}`);
  return el;
}

const canvas = required<HTMLCanvasElement>('canvas#gallery');
const labelRoot = required<HTMLElement>('#labels');
const form = required<HTMLFormElement>('form#controls');
const stats = required<HTMLElement>('#stats');

const NOT_READY: GalleryDebug = { ready: false, buildings: 0, decor: 0, triangles: 0, overBudget: 0 };
window.__gallery = { ...NOT_READY };

const engine = new Engine(canvas, true, { preserveDrawingBuffer: true, stencil: true }, true);
const scene = new Scene(engine);
scene.clearColor = new Color4(0.8, 0.875, 0.91, 1);
// Same light and material as the game, so buildings look here as they will on the map.
const material = vertexColorMaterial(scene);
const lighting = createLighting(scene);
const cam = createCamera(scene, canvas);
const labels = new LabelLayer(labelRoot, scene);
let meshes: Mesh[] = [];
/** The states section's smoke and sign material, while it is shown. */
let states: StatesScene | null = null;
/** World points the "Reset view" framing keeps on screen. */
let view: readonly (readonly number[])[] = [];

function groundMesh(layout: GalleryLayout): Mesh {
  const { min, max } = layoutBounds(layout);
  const b = new MeshBuilder({ ao: null });
  const m = 3;
  b.rect({ o: [min[0] - m, 0, min[2] - m], u: [max[0] - min[0] + 2 * m, 0, 0], v: [0, 0, max[2] - min[2] + 2 * m] }, GRASS);
  for (const row of layout.rows) {
    for (const { key, x, z } of row.items) {
      b.rect({ o: [x, 0.002, z], u: [key.w, 0, 0], v: [0, 0, key.h] }, SIDEWALK);
      b.rect({ o: [x + 0.05, 0.004, z + 0.05], u: [key.w - 0.1, 0, 0], v: [0, 0, key.h - 0.1] }, tint(key.kind));
    }
  }
  const mesh = toMesh('ground', b.build(), scene);
  mesh.material = material;
  mesh.receiveShadows = true;
  mesh.freezeWorldMatrix();
  return mesh;
}

function twoLines(el: HTMLElement, first: string, second: string, over = false): void {
  const t = document.createElement('span');
  t.textContent = second;
  if (over) t.className = 'over';
  el.append(first, document.createElement('br'), t);
}

function clearScene(): void {
  window.__gallery = { ...NOT_READY };
  for (const m of meshes) m.dispose();
  meshes = [];
  states?.dispose();
  states = null;
  labels.clear();
  lighting.shadows.getShadowMap()?.renderList?.splice(0);
}

function publish(debug: Omit<GalleryDebug, 'ready'>): void {
  scene.executeWhenReady(() => {
    scene.onAfterRenderObservable.addOnce(() => {
      window.__gallery = { ready: true, ...debug };
    });
  });
}

function rebuildDecor(seed: number, refit: boolean): void {
  clearScene();
  const started = performance.now();
  const layout = layoutDecor(seed);
  const built = buildDecorScene(layout, scene, material, lighting.shadows);
  meshes = built.meshes;
  for (const l of layout.labels) {
    const label = labels.add(new Vector3(l.x, 0, l.z), 'item');
    label.title = l.title;
    twoLines(label, l.first, l.second, l.over);
  }
  for (const c of layout.captions) {
    const label = labels.add(new Vector3(c.x, 0, c.z), c.kind);
    label.textContent = c.detail ? `${c.text} · ${c.detail}` : c.text;
  }
  const genMs = performance.now() - started;
  view = decorViewPoints(layout, built.height);
  if (refit) fitView();
  const over = layout.overBudget ? ` · ${layout.overBudget} over budget` : '';
  stats.textContent =
    `${built.buildings} buildings · ${built.instances} decor instances · ` +
    `${built.triangles.toLocaleString('en-US')} triangles${over} · generated in ${genMs.toFixed(0)} ms`;
  publish({ buildings: built.buildings, decor: built.instances, triangles: built.triangles, overBudget: layout.overBudget });
}

function rebuildWaste(seed: number, refit: boolean): void {
  clearScene();
  const started = performance.now();
  const layout = layoutWaste(seed);
  const built = buildWasteScene(layout, scene, material, lighting.shadows);
  meshes = built.meshes;
  for (const l of layout.labels) {
    const label = labels.add(new Vector3(l.x, 0, l.z), 'item');
    label.title = l.title;
    twoLines(label, l.first, l.second, l.over);
  }
  for (const c of layout.captions) {
    const label = labels.add(new Vector3(c.x, 0, c.z), c.kind);
    label.textContent = c.detail ? `${c.text} · ${c.detail}` : c.text;
  }
  const genMs = performance.now() - started;
  view = wasteViewPoints(layout, Math.max(built.height, partsHeight(layout)));
  if (refit) fitView();
  const over = layout.overBudget ? ` · ${layout.overBudget} over budget` : '';
  stats.textContent =
    `${built.buildings} buildings · ${built.clusters} waste clusters · ` +
    `${built.triangles.toLocaleString('en-US')} triangles${over} · generated in ${genMs.toFixed(0)} ms`;
  publish({ buildings: built.buildings, decor: built.clusters, triangles: built.triangles, overBudget: layout.overBudget });
}

function rebuildStates(seed: number, refit: boolean): void {
  clearScene();
  const started = performance.now();
  const layout = layoutStates(seed);
  const built = buildStatesScene(layout, scene, material, lighting.shadows);
  states = built;
  meshes = built.meshes;
  for (const l of layout.labels) {
    const label = labels.add(new Vector3(l.x, 0, l.z), 'item');
    label.title = `${l.first}: ${l.second}`;
    twoLines(label, l.first, l.second);
  }
  for (const c of layout.captions) {
    const label = labels.add(new Vector3(c.x, 0, c.z), c.kind);
    label.textContent = c.detail ? `${c.text} · ${c.detail}` : c.text;
  }
  const genMs = performance.now() - started;
  view = statesViewPoints(layout, Math.min(built.height, 2.5));
  if (refit) fitView();
  stats.textContent =
    `${built.buildings} buildings · ${layout.signs.length} signs · ${layout.stacks.length} smoking stacks · ` +
    `${built.triangles.toLocaleString('en-US')} triangles · generated in ${genMs.toFixed(0)} ms`;
  publish({ buildings: built.buildings, decor: layout.signs.length, triangles: built.triangles, overBudget: 0 });
}

function rebuildNetworks(seed: number, refit: boolean): void {
  clearScene();
  const started = performance.now();
  const layout = layoutNetworks(seed);
  const built = buildNetworksScene(layout, scene, material, lighting.shadows);
  meshes = built.meshes;
  for (const b of layout.buildings) {
    const label = labels.add(new Vector3(b.x + b.key.w, 0, b.z), 'item');
    label.title = `${b.first}: ${b.second}`;
    twoLines(label, b.first, b.second);
  }
  for (const c of layout.captions) {
    const label = labels.add(new Vector3(c.x, 0, c.z), c.kind);
    label.textContent = c.detail ? `${c.text} · ${c.detail}` : c.text;
  }
  const genMs = performance.now() - started;
  view = networksViewPoints(layout, Math.min(built.height, 2.5));
  if (refit) fitView();
  stats.textContent = `${built.buildings} buildings · ${built.triangles.toLocaleString('en-US')} triangles · generated in ${genMs.toFixed(0)} ms`;
  publish({ buildings: built.buildings, decor: 0, triangles: built.triangles, overBudget: 0 });
}

function rebuild(options: GalleryOptions, refit: boolean): void {
  if (options.zone === 'networks') {
    rebuildNetworks(options.offset, refit);
    return;
  }
  if (options.zone === 'states') {
    rebuildStates(options.offset, refit);
    return;
  }
  if (options.zone === 'decor') {
    rebuildDecor(options.offset, refit);
    return;
  }
  if (options.zone === 'waste') {
    rebuildWaste(options.offset, refit);
    return;
  }
  clearScene();

  const started = performance.now();
  const layout = layoutGallery(options);
  let total = 0;
  let count = 0;
  let overBudget = 0;
  for (const row of layout.rows) {
    for (const { key, mesh: data, x, z } of row.items) {
      const tris = triangleCount(data);
      const mesh = toMesh(`b-${key.kind}-${key.variant}`, data, scene);
      mesh.position.set(x, 0, z);
      mesh.material = material;
      mesh.receiveShadows = true;
      mesh.freezeWorldMatrix();
      lighting.shadows.addShadowCaster(mesh, false);
      meshes.push(mesh);
      total += tris;
      count += 1;
      const over = tris > triangleBudget(key);
      if (over) overBudget += 1;
      const name = describeBuilding(key);
      const label = labels.add(new Vector3(x + key.w, 0, z), 'item');
      // A growing building's lot (P5-02): width along the front × depth, the front towards the camera.
      const lot = key.kind === 'R' || key.kind === 'C' || key.kind === 'I' ? ` · ${key.w}×${key.h}` : '';
      label.title = `${name}: variant ${key.variant}${lot}, ${tris} of ${triangleBudget(key)} triangles`;
      twoLines(label, name.replace(' (abandoned)', ''), `v${key.variant}${lot} · ${tris}▲`, over);
    }
  }
  for (const c of layout.captions) {
    const label = labels.add(new Vector3(c.x, 0, c.z), c.kind);
    label.textContent = c.detail ? `${c.text} · ${c.detail}` : c.text;
  }
  const genMs = performance.now() - started;
  meshes.push(groundMesh(layout));
  const { min, max } = layoutBounds(layout);
  view = Array.from({ length: 8 }, (_, i) => [(i & 1 ? max : min)[0], (i & 2 ? max : min)[1], (i & 4 ? max : min)[2]]);
  if (refit) fitView();
  const over = overBudget ? ` · ${overBudget} over budget` : '';
  stats.textContent = `${count} buildings · ${total.toLocaleString('en-US')} triangles${over} · generated in ${genMs.toFixed(0)} ms`;
  publish({ buildings: count, decor: 0, triangles: total, overBudget });
}

function fitView(): void {
  cam.fitPoints(view);
}

const initial = bindControls(form, {
  onOptions: rebuild,
  onLabels: (visible) => labelRoot.classList.toggle('hidden', !visible),
  onShadows: (enabled) => {
    lighting.sun.shadowEnabled = enabled;
  },
  onResetView: fitView,
});
rebuild(initial, true);

engine.runRenderLoop(() => {
  states?.update(performance.now());
  scene.render();
});
window.addEventListener('resize', () => {
  engine.resize();
  cam.resize();
});
