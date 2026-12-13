// Waste section of the gallery (P2-08, pure, no Babylon): landfill sites of 2×2 tiles at every fill
// stage, litter of every level at buildings, street piles, burnt-out buildings next to abandoned
// ones, and the waste plants of proto-3 (recycling 3×2, waste-to-energy 4×4) finished and under
// construction. Bands go into the screen like the building gallery; screen coordinates as in
// decor-layout.ts: s to the screen right, d into the screen, a world point (x, z) = (s − d, s + d).

import { describeBuilding, generateBuilding, placedKey, triangleBudget, zoneKey, type BuildingKey } from '../procgen/buildings/index.ts';
import { meshBounds, triangleCount, type MeshData } from '../procgen/mesh-data.ts';
import {
  FENCE,
  landfillFence,
  landfillHeap,
  litterMesh,
  pileMesh,
  WASTE_LEVELS,
  type LandfillStage,
} from '../procgen/waste/index.ts';
import { civicKindsOf, PLACED_NAMES, type Caption } from './layout.ts';

export type WasteTileKind = 'landfill' | 'lot' | 'grass' | 'road';

export interface WasteTile {
  kind: WasteTileKind;
  x: number;
  z: number;
}

/** A mesh in its local frame placed at (x, z) and turned by quarter turns about its footprint centre. */
export interface WastePart {
  mesh: MeshData;
  x: number;
  z: number;
  size: number;
  turns: number;
}

export interface WasteLabel {
  x: number;
  z: number;
  first: string;
  second: string;
  title: string;
  over: boolean;
}

export interface WasteLayout {
  tiles: WasteTile[];
  parts: WastePart[];
  /** Buildings shown with litter or burnt out. */
  buildings: { key: BuildingKey; x: number; z: number }[];
  labels: WasteLabel[];
  captions: Caption[];
  /** Clusters over their triangle budget. */
  overBudget: number;
}

/** Triangle budgets of the waste clusters: a landfill tile (fence and heap), litter, a pile. */
export const WASTE_BUDGET = { landfill: 600, litter: 160, pile: 220 } as const;

const STAGES: readonly { stage: LandfillStage; label: string }[] = [
  { stage: 0, label: 'empty' },
  { stage: 1, label: 'under 25%' },
  { stage: 2, label: '25–60%' },
  { stage: 3, label: '60–99%' },
  { stage: 4, label: 'full' },
];
const PITCH = 3;

function at(s: number, d: number): { x: number; z: number } {
  return { x: s - d, z: s + d };
}

function label(out: WasteLayout, s: number, d: number, first: string, tris: number, budget: number): void {
  const over = tris > budget;
  if (over) out.overBudget++;
  const p = at(s, d);
  out.labels.push({ x: p.x, z: p.z, first, second: `${tris} of ${budget}▲`, title: `${first}: ${tris} triangles (budget ${budget})`, over });
}

/** Front band: a 2×2 landfill site per stage, a road along its front with a gate. */
function landfills(out: WasteLayout, seed: number): void {
  STAGES.forEach(({ stage, label: name }, k) => {
    const { x, z } = at(k * PITCH, 0);
    let tris = 0;
    for (let v = 0; v < 2; v++) {
      for (let u = 0; u < 2; u++) {
        const sides = (v === 0 ? FENCE.N : FENCE.S) | (u === 0 ? FENCE.W : FENCE.E);
        const gates = v === 0 && u === 0 ? FENCE.N : 0;
        const fence = landfillFence(sides, gates);
        out.tiles.push({ kind: 'landfill', x: x + u, z: z + v });
        out.parts.push({ mesh: fence, x: x + u, z: z + v, size: 1, turns: 0 });
        let t = triangleCount(fence);
        if (stage > 0) {
          const heap = landfillHeap(stage, seed + u + 2 * v);
          out.parts.push({ mesh: heap, x: x + u, z: z + v, size: 1, turns: (seed + u + v) % 4 });
          t += triangleCount(heap);
        }
        tris = Math.max(tris, t);
      }
    }
    out.tiles.push({ kind: 'road', x, z: z - 1 }, { kind: 'road', x: x + 1, z: z - 1 });
    label(out, k * PITCH + 2, 0, `landfill · ${name}`, tris, WASTE_BUDGET.landfill);
  });
  const left = at(-0.35, 0);
  out.captions.push({ kind: 'band', text: 'Landfill', detail: 'fill stages', x: left.x, z: left.z });
}

/** Middle band: litter of levels 1–3 at 1×1 and 2×2 buildings, then street piles. */
function litter(out: WasteLayout, seed: number, d: number): void {
  let s = 0;
  for (const level of WASTE_LEVELS) {
    for (const size of [1, 2] as const) {
      const { x, z } = at(s, d);
      // Low buildings, so the litter at their front corner is not hidden behind a tower.
      const key = size === 1 ? zoneKey('R', 1, seed + level) : zoneKey('I', 1, seed + level, 'active', [2, 2]);
      out.buildings.push({ key, x, z });
      for (let v = 0; v < size; v++) for (let u = 0; u < size; u++) out.tiles.push({ kind: 'lot', x: x + u, z: z + v });
      const mesh = litterMesh(level, seed + level, size);
      out.parts.push({ mesh, x, z, size, turns: 0 });
      label(out, s + size, d, `litter L${level} · ${size}×${size}`, triangleCount(mesh), WASTE_BUDGET.litter);
      s += size + 1.2;
    }
  }
  for (const level of WASTE_LEVELS) {
    const { x, z } = at(s, d);
    out.tiles.push({ kind: 'grass', x, z });
    const mesh = pileMesh(level, seed + level);
    out.parts.push({ mesh, x, z, size: 1, turns: 0 });
    label(out, s + 1, d, `street pile L${level}`, triangleCount(mesh), WASTE_BUDGET.pile);
    s += 2.2;
  }
  const left = at(-0.35, d);
  out.captions.push({ kind: 'band', text: 'Street waste', detail: 'backlog and piles', x: left.x, z: left.z });
}

/** Back band: the same buildings abandoned (dusty) and burnt out by a local fire (charred). */
function burnt(out: WasteLayout, seed: number, d: number): void {
  const keys: BuildingKey[] = [zoneKey('R', 2, seed + 4), zoneKey('C', 3, seed + 5), zoneKey('I', 2, seed + 6), zoneKey('R', 4, seed + 7, 'active', [2, 2])];
  let s = 0;
  for (const base of keys) {
    for (const burntOut of [false, true]) {
      const key: BuildingKey = burntOut ? { ...base, state: 'abandoned', burnt: true } : { ...base, state: 'abandoned' };
      const { x, z } = at(s, d);
      out.buildings.push({ key, x, z });
      for (let v = 0; v < key.h; v++) for (let u = 0; u < key.w; u++) out.tiles.push({ kind: 'lot', x: x + u, z: z + v });
      const p = at(s + key.w, d);
      out.labels.push({ x: p.x, z: p.z, first: burntOut ? 'burnt out' : 'abandoned', second: `${key.kind} stage ${key.stage}${key.w * key.h > 1 ? ` · ${key.w}×${key.h}` : ''}`, title: '', over: false });
      s += key.w + 0.8;
    }
    s += 0.6;
  }
  const left = at(-0.35, d);
  out.captions.push({ kind: 'band', text: 'Fire', detail: 'abandoned vs burnt out', x: left.x, z: left.z });
}

/** Back band: the waste plants at their catalog footprints, finished and under construction. */
function plants(out: WasteLayout, seed: number, d: number): void {
  let s = 0;
  for (const kind of civicKindsOf('waste')) {
    for (const state of ['active', 'construction'] as const) {
      const key = placedKey(kind, seed + 1, state);
      const { x, z } = at(s, d);
      out.buildings.push({ key, x, z });
      for (let v = 0; v < key.h; v++) for (let u = 0; u < key.w; u++) out.tiles.push({ kind: 'lot', x: x + u, z: z + v });
      const tris = triangleCount(generateBuilding(key));
      label(out, s + key.w, d, state === 'active' ? PLACED_NAMES[kind] : `${PLACED_NAMES[kind]} · ${describeBuilding(key)}`, tris, triangleBudget(key));
      s += Math.max(key.w, key.h) + 1.2;
    }
  }
  const left = at(-0.35, d);
  out.captions.push({ kind: 'band', text: 'Waste plants', detail: 'recycling and waste-to-energy', x: left.x, z: left.z });
}

/** The whole waste section; `seed` (the gallery's seed offset) reseeds heaps and buildings. */
export function layoutWaste(seed: number): WasteLayout {
  const out: WasteLayout = { tiles: [], parts: [], buildings: [], labels: [], captions: [], overBudget: 0 };
  landfills(out, seed);
  litter(out, seed, 4);
  burnt(out, seed, 9);
  plants(out, seed, 14);
  return out;
}

/** Points the camera keeps in view: tile corners on the ground and at `height`, and the captions. */
export function wasteViewPoints(layout: WasteLayout, height: number): [number, number, number][] {
  const points: [number, number, number][] = [];
  for (const t of layout.tiles) {
    for (const [dx, dz] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) points.push([t.x + dx, 0, t.z + dz], [t.x + dx, height, t.z + dz]);
  }
  for (const c of layout.captions) points.push([c.x, 0, c.z], [c.x - 3, 0, c.z - 3]);
  return points;
}

/** Tallest vertex among the layout's parts (camera fit). */
export function partsHeight(layout: WasteLayout): number {
  return Math.max(0, ...layout.parts.map((p) => meshBounds(p.mesh).max[1]));
}
