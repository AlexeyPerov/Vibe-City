// Building gallery (gallery.html): every procedural building key on one page for visual review.

import { Engine } from '@babylonjs/core/Engines/engine';
import { Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import { Scene } from '@babylonjs/core/scene';
import { describeBuilding, type BuildingKind } from '../procgen/buildings/index.ts';
import { MeshBuilder, triangleCount, type Rgb } from '../procgen/mesh-data.ts';
import { hex } from '../procgen/palette.ts';
import { createLighting } from '../render/lighting.ts';
import { vertexColorMaterial } from '../render/materials.ts';
import { toMesh } from '../render/mesh-convert.ts';
import { createCamera } from './camera.ts';
import { bindControls } from './controls.ts';
import { LabelLayer } from './labels.ts';
import { layoutBounds, layoutGallery, type GalleryLayout, type GalleryOptions } from './layout.ts';

/** Read by e2e tests and screenshot scripts. */
export interface GalleryDebug {
  ready: boolean;
  buildings: number;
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
// Zone tints as in the game (GAME_DESIGN §13): R green, C blue, I amber; services neutral.
const TINT: Record<BuildingKind, Rgb> = {
  R: hex(0x9fd27a),
  C: hex(0x8fc3dc),
  I: hex(0xd9bd78),
  power_plant: hex(0xb8b6ae),
  water_pump: hex(0xb8b6ae),
};

function required<T extends Element>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`gallery.html is missing ${selector}`);
  return el;
}

const canvas = required<HTMLCanvasElement>('canvas#gallery');
const labelRoot = required<HTMLElement>('#labels');
const form = required<HTMLFormElement>('form#controls');
const stats = required<HTMLElement>('#stats');

window.__gallery = { ready: false, buildings: 0, triangles: 0, overBudget: 0 };

const engine = new Engine(canvas, true, { preserveDrawingBuffer: true, stencil: true }, true);
const scene = new Scene(engine);
scene.clearColor = new Color4(0.8, 0.875, 0.91, 1);
// Same light and material as the game, so buildings look here as they will on the map.
const material = vertexColorMaterial(scene);
const lighting = createLighting(scene);
const cam = createCamera(scene, canvas);
const labels = new LabelLayer(labelRoot, scene);
let meshes: Mesh[] = [];
let current: GalleryLayout = { rows: [], captions: [] };

function groundMesh(layout: GalleryLayout): Mesh {
  const { min, max } = layoutBounds(layout);
  const b = new MeshBuilder({ ao: null });
  const m = 3;
  b.rect({ o: [min[0] - m, 0, min[2] - m], u: [max[0] - min[0] + 2 * m, 0, 0], v: [0, 0, max[2] - min[2] + 2 * m] }, GRASS);
  for (const row of layout.rows) {
    for (const { key, x, z } of row.items) {
      b.rect({ o: [x, 0.002, z], u: [key.w, 0, 0], v: [0, 0, key.h] }, SIDEWALK);
      b.rect({ o: [x + 0.05, 0.004, z + 0.05], u: [key.w - 0.1, 0, 0], v: [0, 0, key.h - 0.1] }, TINT[key.kind]);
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

function rebuild(options: GalleryOptions, refit: boolean): void {
  window.__gallery = { ready: false, buildings: 0, triangles: 0, overBudget: 0 };
  for (const m of meshes) m.dispose();
  meshes = [];
  labels.clear();
  lighting.shadows.getShadowMap()?.renderList?.splice(0);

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
      const over = tris > row.budget;
      if (over) overBudget += 1;
      const name = describeBuilding(key);
      const label = labels.add(new Vector3(x + key.w, 0, z), 'item');
      label.title = `${name}: variant ${key.variant}, ${tris} of ${row.budget} triangles`;
      twoLines(label, name.replace(' (abandoned)', ''), `v${key.variant} · ${tris}▲`, over);
    }
  }
  for (const c of layout.captions) {
    const label = labels.add(new Vector3(c.x, 0, c.z), c.kind);
    label.textContent = c.detail ? `${c.text} · ${c.detail}` : c.text;
  }
  const genMs = performance.now() - started;
  meshes.push(groundMesh(layout));
  current = layout;
  if (refit) fitView();
  const over = overBudget ? ` · ${overBudget} over budget` : '';
  stats.textContent = `${count} buildings · ${total.toLocaleString('en-US')} triangles${over} · generated in ${genMs.toFixed(0)} ms`;
  scene.executeWhenReady(() => {
    scene.onAfterRenderObservable.addOnce(() => {
      window.__gallery = { ready: true, buildings: count, triangles: total, overBudget };
    });
  });
}

function fitView(): void {
  const { min, max } = layoutBounds(current);
  cam.fit(min, max);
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

engine.runRenderLoop(() => scene.render());
window.addEventListener('resize', () => {
  engine.resize();
  cam.resize();
});
