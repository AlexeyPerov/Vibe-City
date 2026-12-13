// States section of the gallery (proto-3 P3-12, pure, no Babylon): what the city shows over and around its
// buildings — every facility marker (the strike pin among them) over a civic building of its kind, buildings
// lit and left dark by a rolling blackout, the smoking plants with the stacks their smoke leaves, and parks
// kept and run down (parks funding below 60 %). Bands go into the screen like the waste section; screen
// coordinates as in decor-layout.ts: s to the screen right, d into the screen, a world point (x, z) = (s − d, s + d).

import { placedKey, smokeStackTops, zoneKey, type BuildingKey, type CivicKind, type PlaceableKind } from '../procgen/buildings/index.ts';
import type { Vec3 } from '../procgen/mesh-data.ts';
import { MARKER_KINDS, type MarkerKind, type SmokeKind } from '../render/facility-status.ts';
import { PLACED_NAMES, type Caption } from './layout.ts';

/** A building of the section, its footprint's (0, 0) corner at (x, z), unturned. */
export interface StatesBuilding {
  key: BuildingKey;
  x: number;
  z: number;
}

/** A sign over a building: a facility marker pin or the dark badge, its foot at the building's top centre. */
export interface StatesSign {
  sign: MarkerKind | 'dark';
  /** The building it stands on (index into `buildings`). */
  building: number;
}

/** A stack that smokes, in world coordinates, with the plume of its kind. */
export interface StatesStack {
  kind: SmokeKind;
  x: number;
  y: number;
  z: number;
  /** Keeps the puffs of different stacks out of step. */
  id: number;
}

export interface StatesLabel {
  x: number;
  z: number;
  first: string;
  second: string;
}

export interface StatesLayout {
  buildings: StatesBuilding[];
  signs: StatesSign[];
  stacks: StatesStack[];
  labels: StatesLabel[];
  captions: Caption[];
}

/** What each marker means, under its building. */
export const SIGN_NAMES: Readonly<Record<MarkerKind | 'dark', string>> = {
  no_road: 'no road',
  no_power: 'no power',
  no_water: 'no water',
  unfunded: 'unfunded',
  strike: 'on strike',
  worn: 'worn out (< 10 %)',
  polluted: 'polluted water',
  pipe_broken: 'broken pipe',
  overloaded: 'overloaded',
  dark: 'dark (blackout)',
};

/**
 * The building each marker stands on: a civic kind per facility marker, a plant or water building per utility marker
 * (P4-06), the strike over every striking department's.
 */
const MARKER_HOSTS: Readonly<Record<MarkerKind, PlaceableKind>> = {
  no_road: 'police_post',
  no_power: 'recycling_center',
  no_water: 'clinic',
  unfunded: 'fire_station',
  strike: 'police_station',
  worn: 'wind_turbine', // not a smoking kind: the smoke band finds its plants by kind
  polluted: 'water_pump',
  pipe_broken: 'water_tower',
  overloaded: 'primary_school',
};
/** The other departments that strike (police is the marker band's own). */
const STRIKING: readonly CivicKind[] = ['fire_headquarters', 'secondary_school', 'medical_center'];
const SMOKING: readonly SmokeKind[] = ['gas_plant', 'coal_plant', 'oil_plant', 'waste_to_energy'];
const PARKS: readonly CivicKind[] = ['park', 'playground', 'green', 'plaza', 'large_park'];
const GAP = 1;

function at(s: number, d: number): { x: number; z: number } {
  return { x: s - d, z: s + d };
}

function put(out: StatesLayout, key: BuildingKey, s: number, d: number, first: string, second: string): number {
  const { x, z } = at(s, d);
  out.buildings.push({ key, x, z });
  const p = at(s + key.w, d);
  out.labels.push({ x: p.x, z: p.z, first, second });
  return out.buildings.length - 1;
}

function caption(out: StatesLayout, d: number, text: string, detail: string): void {
  const left = at(-0.35, d);
  out.captions.push({ kind: 'band', text, detail, x: left.x, z: left.z });
}

/** Front band: every facility marker over a civic building, then the strike over the other departments. */
function markers(out: StatesLayout, seed: number, d: number): void {
  let s = 0;
  for (const sign of MARKER_KINDS) {
    const kind = MARKER_HOSTS[sign];
    const key = placedKey(kind, seed + 1);
    out.signs.push({ sign, building: put(out, key, s, d, SIGN_NAMES[sign], PLACED_NAMES[kind]) });
    s += Math.max(key.w, key.h) + GAP;
  }
  for (const kind of STRIKING) {
    const key = placedKey(kind, seed + 2);
    out.signs.push({ sign: 'strike', building: put(out, key, s, d, SIGN_NAMES.strike, PLACED_NAMES[kind]) });
    s += Math.max(key.w, key.h) + GAP;
  }
  caption(out, d, 'Markers', 'facility status, strike');
}

/** Second band: buildings with power and the same ones left dark by a rolling blackout. */
function blackout(out: StatesLayout, seed: number, d: number): void {
  const keys: BuildingKey[] = [zoneKey('R', 2, seed + 3), zoneKey('C', 2, seed + 4), zoneKey('I', 2, seed + 5), zoneKey('R', 1, seed + 6)];
  let s = 0;
  for (const key of keys) {
    const what = `${key.kind} stage ${key.stage}${key.w * key.h > 1 ? ` · ${key.w}×${key.h}` : ''}`;
    put(out, key, s, d, 'powered', what);
    s += key.w + 0.6;
    out.signs.push({ sign: 'dark', building: put(out, key, s, d, SIGN_NAMES.dark, what) });
    s += key.w + GAP;
  }
  caption(out, d, 'Rolling blackout', 'lit and dark');
}

/** Third band: the plants that smoke while they work, smoke at their stacks. */
function smoke(out: StatesLayout, seed: number, d: number): void {
  let s = 0;
  for (const kind of SMOKING) {
    const key = placedKey(kind, seed + 7);
    const k = put(out, key, s, d, PLACED_NAMES[kind], 'working: smoke');
    const { x, z } = out.buildings[k]!;
    smokeStackTops(kind, key.variant).forEach(([lx, ly, lz]: Vec3, j) => out.stacks.push({ kind, x: x + lx, y: ly, z: z + lz, id: k * 4 + j }));
    s += key.w + GAP + 0.4;
  }
  caption(out, d, 'Smoke', 'working plants');
}

/** Back band: parks kept and run down (parks funding below 60 %). */
function parks(out: StatesLayout, seed: number, d: number): void {
  let s = 0;
  for (const kind of PARKS) {
    for (const neglected of [false, true]) {
      const base = placedKey(kind, seed + 8);
      const key: BuildingKey = neglected ? { ...base, neglected: true } : base;
      put(out, key, s, d, neglected ? 'run-down' : 'kept', PLACED_NAMES[kind]);
      s += key.w + 0.6;
    }
    s += GAP - 0.6;
  }
  caption(out, d, 'Parks', 'funding below 60%: run-down');
}

/** The whole states section; `seed` (the gallery's seed offset) reseeds the buildings. */
export function layoutStates(seed: number): StatesLayout {
  const out: StatesLayout = { buildings: [], signs: [], stacks: [], labels: [], captions: [] };
  parks(out, seed, 0);
  // Low buildings in the front bands, so none hides the band behind it.
  blackout(out, seed, 5);
  markers(out, seed, 10);
  smoke(out, seed, 17);
  return out;
}

/** Points the camera keeps in view: footprint corners on the ground and at `height`, and the captions. */
export function statesViewPoints(layout: StatesLayout, height: number): [number, number, number][] {
  const points: [number, number, number][] = [];
  for (const { key, x, z } of layout.buildings) {
    for (const [dx, dz] of [[0, 0], [key.w, 0], [0, key.h], [key.w, key.h]] as const) points.push([x + dx, 0, z + dz], [x + dx, height, z + dz]);
  }
  // Captions run to the left of their point: keep room for the longest.
  for (const c of layout.captions) points.push([c.x, 0, c.z], [c.x - 8, 0, c.z - 8]);
  return points;
}
