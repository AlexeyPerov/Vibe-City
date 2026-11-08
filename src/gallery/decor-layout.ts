// Decor section of the gallery (pure, no Babylon): every template on its own tile, a 3×3 block of
// tree tiles per species (treeTransforms) and a small street with lamps (lampPositions) and
// buildings for scale. Bands go into the screen like the building gallery: low at the front.
//
// Screen coordinates as in layout.ts: s grows to the screen right along (1, 0, 1), d grows into
// the screen along (-1, 0, 1); a world point is (x, z) = (s - d, s + d).

import { zoneKey, type BuildingKey, type ZoneKind } from '../procgen/buildings/index.ts';
import {
  DECOR_TEMPLATES,
  decorBudget,
  lampPositions,
  TREE_SPECIES,
  treeTransforms,
  type DecorInstance,
  type DecorTemplate,
} from '../procgen/decor/index.ts';
import { triangleCount } from '../procgen/mesh-data.ts';
import { RoadMask } from '../core/rules/roads.ts';
import type { Caption } from './layout.ts';

export type DecorTileKind = 'showcase' | 'grass' | 'road' | 'lot';

export interface DecorTile {
  kind: DecorTileKind;
  /** World position of the tile's (0, 0) corner. */
  x: number;
  z: number;
  /** Road connections (`RoadMask` bits) for road tiles. */
  mask: number;
  /** Zone tint of a building lot. */
  zone: ZoneKind | null;
}

export interface DecorBuilding {
  key: BuildingKey;
  x: number;
  z: number;
  /** Quarter turns about the lot centre that put the front (−Z) towards the road. */
  turns: number;
}

/** Two-line label under a ground point (template names, tile counts). */
export interface DecorLabel {
  x: number;
  z: number;
  first: string;
  second: string;
  title: string;
  over: boolean;
}

export interface DecorLayout {
  tiles: DecorTile[];
  instances: DecorInstance[];
  buildings: DecorBuilding[];
  labels: DecorLabel[];
  captions: Caption[];
  /** Templates over their triangle budget. */
  overBudget: number;
}

const SHOWCASE_PITCH = 1.3;
const SHOWCASE_S0 = 3;
const FOREST_DEPTH = 3.4;
const FOREST_PITCH = 4;
/**
 * Street map, row by row from north (−Z) to south: `=` road, `r`/`R` residential stage 1/2,
 * `c`/`C` commercial stage 1/2, `i` industrial stage 1, `1`-`4` tree tile of that variant, `.` grass.
 */
const STREET = ['11.1.1r=c222', '1.111.r=r2.2', 'rR1ccr.=Ccrr', '============', 'rr=Rr3.=iicr', '33=3.3r=i4.4', '441.44R=i141'];
const STREET_W = STREET[0]!.length;
const STREET_H = STREET.length;
/** World corner of the street block: its front corner sits behind the tree tiles. */
const STREET_X = -9.75;
const STREET_Z = 15.25;
const BUILDINGS: Readonly<Record<string, { zone: ZoneKind; tier: 1 | 2 }>> = {
  r: { zone: 'R', tier: 1 },
  R: { zone: 'R', tier: 2 },
  c: { zone: 'C', tier: 1 },
  C: { zone: 'C', tier: 2 },
  i: { zone: 'I', tier: 1 },
};
const SPECIES_NAMES = ['deciduous', 'spruce', 'poplar', 'shrub tree'];
/** Screen-left room (in s units) kept for a band caption's text when framing the view. */
const CAPTION_ROOM = 3;

function at(s: number, d: number): { x: number; z: number } {
  return { x: s - d, z: s + d };
}

function tile(kind: DecorTileKind, x: number, z: number, mask = 0, zone: ZoneKind | null = null): DecorTile {
  return { kind, x, z, mask, zone };
}

function shifted(list: readonly DecorInstance[], dx: number, dz: number): DecorInstance[] {
  return list.map((d) => ({ ...d, x: d.x + dx, z: d.z + dz }));
}

/** The street's character at (u, v); outside the block it continues straight roads outwards. */
function streetAt(u: number, v: number): string {
  return STREET[v]?.[u] ?? '';
}

function isRoad(u: number, v: number): boolean {
  if (u >= 0 && u < STREET_W && v >= 0 && v < STREET_H) return streetAt(u, v) === '=';
  // Beyond the block edge a road goes on if it runs straight into the edge (like the highway).
  const cu = Math.min(STREET_W - 1, Math.max(0, u));
  const cv = Math.min(STREET_H - 1, Math.max(0, v));
  return streetAt(cu, cv) === '=' && streetAt(2 * cu - u, 2 * cv - v) === '=';
}

function streetMask(u: number, v: number): number {
  let mask = 0;
  if (isRoad(u, v - 1)) mask |= RoadMask.N;
  if (isRoad(u + 1, v)) mask |= RoadMask.E;
  if (isRoad(u, v + 1)) mask |= RoadMask.S;
  if (isRoad(u - 1, v)) mask |= RoadMask.W;
  return mask;
}

/** Quarter turns that face a lot towards its road: south, north, west, then east. */
function facing(u: number, v: number): number {
  if (streetAt(u, v + 1) === '=') return 2;
  if (streetAt(u, v - 1) === '=') return 0;
  if (streetAt(u - 1, v) === '=') return 1;
  return 3;
}

function showcase(out: DecorLayout): void {
  DECOR_TEMPLATES.forEach((t: DecorTemplate, i) => {
    const { x, z } = at(SHOWCASE_S0 + i * SHOWCASE_PITCH, 0);
    out.tiles.push(tile('showcase', x, z));
    // The lamp turns its arm to the screen's lower right, so it shows in profile.
    out.instances.push({ template: t.id, x: x + 0.5, y: 0, z: z + 0.5, rotation: t.kind === 'lamp' ? -Math.PI / 2 : 0, scaleXZ: 1, scaleY: 1 });
    const tris = triangleCount(t.meshData);
    const budget = decorBudget(t.id);
    const over = tris > budget;
    if (over) out.overBudget += 1;
    out.labels.push({
      x: x + 1,
      z,
      first: t.name,
      second: `${tris} of ${budget}▲ · h ${t.height.toFixed(2)}`,
      title: `${t.id}: ${tris} triangles (budget ${budget}), height ${t.height.toFixed(3)}, footprint radius ${t.footprintRadius.toFixed(3)}`,
      over,
    });
  });
  const left = at(SHOWCASE_S0 - 0.35, 0);
  out.captions.push({ kind: 'band', text: 'Templates', detail: 'scale 1', x: left.x, z: left.z });
}

function forests(out: DecorLayout, seed: number): void {
  TREE_SPECIES.forEach((_, j) => {
    const variant = j + 1;
    const { x: x0, z: z0 } = at(FOREST_PITCH * j, FOREST_DEPTH);
    let count = 0;
    for (let v = 0; v < 3; v++) {
      for (let u = 0; u < 3; u++) {
        out.tiles.push(tile('grass', x0 + u, z0 + v));
        // Non-negative tile coordinates feed the rule, as map tiles would; then move into place.
        const list = shifted(treeTransforms(u + 3 * j, v, variant, seed), x0 - 3 * j, z0);
        count += list.length;
        out.instances.push(...list);
      }
    }
    const front = at(FOREST_PITCH * j + 1.5, FOREST_DEPTH - 1.65);
    out.labels.push({ x: front.x, z: front.z, first: `tree = ${variant} · ${SPECIES_NAMES[j]}`, second: `9 tiles · ${count} instances`, title: `treeTransforms(x, y, ${variant}, ${seed})`, over: false });
  });
  const left = at(-0.35, FOREST_DEPTH);
  out.captions.push({ kind: 'band', text: 'Tree tiles', detail: 'treeTransforms', x: left.x, z: left.z });
}

function street(out: DecorLayout, seed: number): void {
  let index = 0;
  for (let v = 0; v < STREET_H; v++) {
    for (let u = 0; u < STREET_W; u++) {
      const c = streetAt(u, v);
      const x = STREET_X + u;
      const z = STREET_Z + v;
      if (c === '=') {
        const mask = streetMask(u, v);
        out.tiles.push(tile('road', x, z, mask));
        out.instances.push(...shifted(lampPositions(mask, u, v), STREET_X, STREET_Z));
        continue;
      }
      const building = BUILDINGS[c];
      if (building) {
        out.tiles.push(tile('lot', x, z, 0, building.zone));
        out.buildings.push({ key: zoneKey(building.zone, building.tier, seed + index++), x, z, turns: facing(u, v) });
        continue;
      }
      out.tiles.push(tile('grass', x, z));
      const variant = Number(c);
      if (variant > 0) out.instances.push(...shifted(treeTransforms(u, v + 10, variant, seed), STREET_X, STREET_Z - 10));
    }
  }
  const left = at((STREET_X + STREET_Z) / 2 - 0.35, (STREET_Z - STREET_X) / 2);
  out.captions.push({ kind: 'band', text: 'Street', detail: 'lampPositions · buildings for scale', x: left.x, z: left.z });
}

/** The whole decor section; `seed` (the gallery's seed offset) reseeds trees and building variants. */
export function layoutDecor(seed: number): DecorLayout {
  const out: DecorLayout = { tiles: [], instances: [], buildings: [], labels: [], captions: [], overBudget: 0 };
  showcase(out);
  forests(out, seed);
  street(out, seed);
  return out;
}

/**
 * Points the camera must keep in view: tile corners on the ground and at `height` (the tallest
 * thing in the section), and the caption anchors. The bands run diagonally across the world axes,
 * so a world-aligned box would leave much empty screen.
 */
export function decorViewPoints(layout: DecorLayout, height: number): [number, number, number][] {
  const points: [number, number, number][] = [];
  for (const t of layout.tiles) {
    for (const [dx, dz] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
      points.push([t.x + dx, 0, t.z + dz], [t.x + dx, height, t.z + dz]);
    }
  }
  // Band captions are right-aligned at their anchor: keep room for the text on its left.
  for (const c of layout.captions) points.push([c.x, 0, c.z], [c.x - CAPTION_ROOM, 0, c.z - CAPTION_ROOM]);
  return points;
}
