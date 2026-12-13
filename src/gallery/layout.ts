// Gallery layout: which keys to show and where (pure, no Babylon). It also generates the meshes,
// because band spacing depends on how tall the buildings actually are.
//
// The camera looks from +X/-Z (game iso view), so screen-right is the world (1, 0, 1) diagonal and
// "into the screen" is (-1, 0, 1). Zones are groups side by side along screen-right; stages are
// bands stacked into the screen, tallest at the back, so no band hides the one in front of it.
//
// Growing buildings (P5-02): R and C stages 1–8, I 1–3 and farms, each row cycling through the lot sizes its stage
// takes in the simulation (`BALANCE.zoneStages.lots`, width along the front × depth), shown unturned (front to −Z).

import { BALANCE } from '../core/config/balance.ts';
import { placeableSpec, type KindRole } from '../core/config/civic.ts';
import { MAX_STAGE, type BuildingStage } from '../core/types.ts';
import { meshBounds, type MeshData } from '../procgen/mesh-data.ts';
import {
  CIVIC_KINDS,
  farmKey,
  generateBuilding,
  heightLimit,
  placedKey,
  TOP_STAGE,
  triangleBudget,
  UTILITY_KINDS,
  zoneKey,
  type BuildingKey,
  type BuildingState,
  type CivicKind,
  type PlaceableKind,
  type UtilityKind,
  type ZoneKind,
} from '../procgen/buildings/index.ts';

/**
 * `decor` switches to the decor section (decor-layout.ts), `waste` to the waste section
 * (waste-layout.ts, P2-08: landfills, street waste, fire, and the two waste plants), `states` to the states
 * section (states-layout.ts, P3-12: markers and the strike, the blackout, smoke, run-down parks); stage and
 * state do not apply there. `utility` shows the power and water buildings, `civic` the police, fire, school
 * and health buildings, `parks` the eight parks — one row per kind at its catalog footprint (stage
 * does not apply; placed buildings are never abandoned). `I` shows industry and farms.
 */
export type ZoneFilter = 'all' | ZoneKind | 'utility' | 'civic' | 'parks' | 'decor' | 'waste' | 'states' | 'networks';
/** One growth stage (R and C 1–8, I 1–3; farms show with stage 1) or all of them. */
export type StageFilter = 'all' | BuildingStage;
/** `neglected`: the parks run down (parks funding below 60 %, P3-12); every other section shows them active. */
export type StateFilter = 'all' | BuildingState | 'neglected';

export interface GalleryOptions {
  zone: ZoneFilter;
  stage: StageFilter;
  state: StateFilter;
  /** Added to every variant number, to browse more seeds. */
  offset: number;
  perRow: number;
}

export interface GalleryItem {
  key: BuildingKey;
  mesh: MeshData;
  /** World position of the footprint's (0, 0) corner. */
  x: number;
  z: number;
}

export interface GalleryRow {
  items: GalleryItem[];
  budget: number;
  heightLimit: number;
  /** Tallest vertex in the row. */
  height: number;
}

/** Text pinned to a ground point: band captions sit left of a band, group captions in front. */
export interface Caption {
  kind: 'band' | 'group';
  text: string;
  detail: string;
  x: number;
  z: number;
}

export interface GalleryLayout {
  rows: GalleryRow[];
  captions: Caption[];
}

export const DEFAULT_OPTIONS: GalleryOptions = { zone: 'all', stage: 'all', state: 'active', offset: 0, perRow: 6 };

const ZONE_NAMES: Record<ZoneKind, string> = { R: 'Residential', C: 'Commercial', I: 'Industrial' };

/** Lot sizes `[width along the front, depth]` a row of `zone` at `stage` cycles through (the simulation's own). */
export function galleryLots(zone: ZoneKind | 'farm', stage: number): readonly (readonly [number, number])[] {
  if (zone === 'farm') return BALANCE.zoneStages.lots.farm;
  return BALANCE.zoneStages.lots[zone][stage - 1] ?? [[1, 1]];
}
/** Display names of the placed kinds (proto-3 catalog, GAME_DESIGN §2). */
export const PLACED_NAMES: Record<PlaceableKind, string> = {
  police_post: 'Police post',
  police_station: 'Police station',
  police_headquarters: 'Police headquarters',
  fire_station: 'Fire station',
  fire_headquarters: 'Fire headquarters',
  primary_school: 'Primary school',
  secondary_school: 'Secondary school',
  clinic: 'Clinic',
  medical_center: 'Medical center',
  lawn: 'Lawn',
  park: 'Small park',
  playground: 'Playground',
  square: 'Square',
  green: 'Park green',
  plaza: 'Plaza',
  large_park: 'Large park',
  large_plaza: 'Large plaza',
  beach: 'Beach',
  recycling_center: 'Recycling center',
  waste_to_energy: 'Waste-to-energy plant',
  wind_turbine: 'Wind turbine',
  gas_plant: 'Gas power plant',
  coal_plant: 'Coal power plant',
  oil_plant: 'Oil power plant',
  water_tower: 'Water tower',
  water_pump: 'Water pump',
  water_treatment: 'Water treatment plant',
};

/** Roles shown in the civic section; parks have their own section, waste plants are in the waste section. */
const SERVICE_ROLES: readonly KindRole[] = ['police', 'fire', 'education', 'health'];

/** Civic kinds of a gallery section, in catalog order. */
export function civicKindsOf(section: 'civic' | 'parks' | 'waste'): CivicKind[] {
  const roles: readonly KindRole[] = section === 'civic' ? SERVICE_ROLES : [section];
  return CIVIC_KINDS.filter((k) => roles.includes(placeableSpec(k).role));
}

/** Utilities in the overview, one per stage band: the small ones in front, the coal plant with the towers of stage 7. */
const OVERVIEW_UTILITIES: readonly (readonly [UtilityKind, BuildingStage])[] = [
  ['water_pump', 1],
  ['water_tower', 2],
  ['wind_turbine', 3],
  ['coal_plant', 7],
];
const STATES: readonly BuildingState[] = ['active', 'construction', 'abandoned'];
const ITEM_GAP = 0.3;
const GROUP_GAP = 1.6;
const BAND_GAP = 1.4;
/** On screen a height h covers 1.22·h of band depth at the iso angle (sin 60° / (cos 60° · √2)). */
const OCCLUSION = 1.25;

interface RowSpec {
  group: string;
  groupLabel: string;
  band: string;
  bandLabel: string;
  /** The key of the row's `index`-th item (a growing building's row cycles through its lot sizes). */
  make: (variant: number, index: number) => BuildingKey;
}

/** The key of a growing building's row: the `index`-th lot size of its stage, in turn. */
function lotKey(zone: ZoneKind | 'farm', stage: number, state: BuildingState): (variant: number, index: number) => BuildingKey {
  const lots = galleryLots(zone, stage);
  return (v, i) => {
    const lot = lots[i % lots.length]!;
    return zone === 'farm' ? farmKey(v, state, lot) : zoneKey(zone, stage, v, state, lot);
  };
}

function stateSuffix(states: readonly BuildingState[], state: BuildingState): string {
  return states.length > 1 || state !== 'active' ? ` · ${state}` : '';
}

function rowSpecs(o: GalleryOptions): RowSpec[] {
  // Only parks run down: the other sections show the state as active.
  const states = o.state === 'all' ? STATES : [o.state === 'neglected' ? 'active' : o.state];
  const specs: RowSpec[] = [];
  const zones: ZoneKind[] = o.zone === 'R' || o.zone === 'C' || o.zone === 'I' ? [o.zone] : o.zone === 'all' ? ['R', 'C', 'I'] : [];
  const stages: number[] = o.stage === 'all' ? Array.from({ length: MAX_STAGE }, (_, i) => i + 1) : [o.stage];
  // One stage in one state: zones become rows (R above C above I, then farms) for a side-by-side comparison.
  const zonesAsRows = stages.length === 1 && states.length === 1;
  const rows: (ZoneKind | 'farm')[] = [...zones, ...(zones.includes('I') ? (['farm'] as const) : [])];
  for (const zone of rows) {
    const name = zone === 'farm' ? 'Farms' : ZONE_NAMES[zone];
    for (const stage of stages) {
      // Farms have no stages: they show once, with stage 1.
      if (zone === 'farm' ? stage !== 1 : stage > TOP_STAGE[zone]) continue;
      for (const state of states) {
        const what = zone === 'farm' ? 'Farm' : `Stage ${stage}`;
        const bandLabel = `${what}${stateSuffix(states, state)}`;
        const make = lotKey(zone, stage, state);
        specs.push(
          zonesAsRows
            ? { group: 'zones', groupLabel: '', band: zone, bandLabel: `${name} · ${bandLabel}`, make }
            : { group: zone, groupLabel: name, band: `${zone === 'farm' ? 'farm' : stage}|${state}`, bandLabel, make },
        );
      }
    }
  }
  // Power and water buildings: a few join the overview (one per stage band) or all show on their own.
  const alone = o.zone === 'utility';
  if (alone || (o.zone === 'all' && o.stage === 'all')) {
    const kinds: readonly (readonly [UtilityKind, BuildingStage | null])[] = alone ? UTILITY_KINDS.map((k) => [k, null] as const) : OVERVIEW_UTILITIES;
    for (const [kind, tier] of kinds) {
      for (const state of states) {
        specs.push({
          group: 'utility',
          groupLabel: 'Utility',
          band: tier === null ? `${kind}|${state}` : `${tier}|${state}`,
          bandLabel: `${PLACED_NAMES[kind]}${stateSuffix(states, state)}`,
          make: (v) => placedKey(kind, v, state),
        });
      }
    }
  }
  if (o.zone === 'civic' || o.zone === 'parks') {
    // Placed buildings are never abandoned: "all three" shows them finished and under construction, parks also
    // run down (P3-12).
    const all: readonly ('active' | 'construction' | 'neglected')[] = o.zone === 'parks' ? ['active', 'neglected', 'construction'] : ['active', 'construction'];
    const one = o.state === 'neglected' && o.zone !== 'parks' ? 'active' : o.state === 'abandoned' ? 'active' : o.state;
    const civicStates = o.state === 'all' ? all : [one as 'active' | 'construction' | 'neglected'];
    const label = o.zone === 'civic' ? 'Civic' : 'Parks';
    for (const kind of civicKindsOf(o.zone)) {
      for (const state of civicStates) {
        const suffix = civicStates.length > 1 || state !== 'active' ? ` · ${state === 'neglected' ? 'run-down' : state}` : '';
        specs.push({
          group: o.zone,
          groupLabel: label,
          band: `${kind}|${state}`,
          bandLabel: `${PLACED_NAMES[kind]}${suffix}`,
          make: (v) => (state === 'neglected' ? { ...placedKey(kind, v), neglected: true } : placedKey(kind, v, state)),
        });
      }
    }
  }
  return specs;
}

interface BuiltRow {
  spec: RowSpec;
  keys: BuildingKey[];
  meshes: MeshData[];
  height: number;
  /** Where each item starts along the row, from the row's start: each steps by its own largest side. */
  offsets: number[];
  /** Length of the row along the diagonal. */
  length: number;
  /** Largest side of any item. */
  size: number;
}

export function layoutGallery(o: GalleryOptions): GalleryLayout {
  const built: BuiltRow[] = rowSpecs(o).map((spec) => {
    const keys = Array.from({ length: o.perRow }, (_, i) => spec.make(o.offset + i, i));
    const meshes = keys.map(generateBuilding);
    const height = Math.max(0, ...meshes.map((m) => meshBounds(m).max[1]));
    // Items step along the screen-right diagonal by their largest side, so oblong lots never touch.
    const offsets: number[] = [];
    let at = 0;
    for (const k of keys) {
      offsets.push(at);
      at += Math.max(k.w, k.h) + ITEM_GAP;
    }
    return { spec, keys, meshes, height, offsets, length: at - ITEM_GAP, size: Math.max(...keys.map((k) => Math.max(k.w, k.h))) };
  });

  // Groups side by side, in order of first appearance.
  const groups = [...new Set(built.map((r) => r.spec.group))];
  const groupStart = new Map<string, number>();
  const groupWidth = new Map<string, number>();
  let cursor = 0;
  for (const g of groups) {
    const width = Math.max(...built.filter((r) => r.spec.group === g).map((r) => r.length));
    groupStart.set(g, cursor);
    groupWidth.set(g, width);
    cursor += width + GROUP_GAP;
  }

  // Bands: tallest at the back; depth accumulates from the front band.
  const bandIds = [...new Set(built.map((r) => r.spec.band))];
  const bands = bandIds.map((id, i) => {
    const rows = built.filter((r) => r.spec.band === id);
    return { id, i, rows, height: Math.max(...rows.map((r) => r.height)), size: Math.max(...rows.map((r) => r.size)) };
  });
  bands.sort((a, b) => b.height - a.height || a.i - b.i);
  const depth = new Map<string, number>();
  let d = 0;
  for (let k = bands.length - 1; k >= 0; k--) {
    const band = bands[k]!;
    const front = bands[k + 1];
    if (front) d += (front.size + band.size) / 2 + BAND_GAP + OCCLUSION * front.height;
    depth.set(band.id, Math.round(d * 4) / 4);
  }

  const rows: GalleryRow[] = built.map((r) => {
    const dd = depth.get(r.spec.band)!;
    const start = groupStart.get(r.spec.group)!;
    const items = r.keys.map((key, c) => ({ key, mesh: r.meshes[c]!, x: start + r.offsets[c]! - dd, z: start + r.offsets[c]! + dd }));
    return { items, budget: Math.max(...r.keys.map(triangleBudget)), heightLimit: Math.max(...r.keys.map(heightLimit)), height: r.height };
  });

  const single = groups.length === 1;
  const captions: Caption[] = [];
  for (const band of bands) {
    const dd = depth.get(band.id)!;
    const first = band.rows.reduce((a, b) => (groupStart.get(a.spec.group)! <= groupStart.get(b.spec.group)! ? a : b));
    const start = groupStart.get(first.spec.group)!;
    const text = single && first.spec.groupLabel ? `${first.spec.groupLabel} · ${first.spec.bandLabel}` : first.spec.bandLabel;
    const budget = Math.max(...first.keys.map(triangleBudget));
    captions.push({ kind: 'band', text, detail: `≤${budget}▲`, x: start - dd - 0.35, z: start + dd - 0.35 });
  }
  if (!single) {
    const frontDepth = Math.min(...depth.values());
    for (const g of groups) {
      const mid = groupStart.get(g)! + groupWidth.get(g)! / 2;
      const label = built.find((r) => r.spec.group === g)!.spec.groupLabel;
      captions.push({ kind: 'group', text: label, detail: '', x: mid - frontDepth + 1.9, z: mid + frontDepth - 1.4 });
    }
  }
  return { rows, captions };
}

/** World-space bounds of a layout (buildings and captions). */
export function layoutBounds(layout: GalleryLayout): { min: [number, number, number]; max: [number, number, number] } {
  const min: [number, number, number] = [Infinity, 0, Infinity];
  const max: [number, number, number] = [-Infinity, 0, -Infinity];
  for (const row of layout.rows) {
    for (const it of row.items) {
      min[0] = Math.min(min[0], it.x);
      min[2] = Math.min(min[2], it.z);
      max[0] = Math.max(max[0], it.x + it.key.w);
      max[2] = Math.max(max[2], it.z + it.key.h);
    }
    max[1] = Math.max(max[1], row.height);
  }
  for (const c of layout.captions) {
    min[0] = Math.min(min[0], c.x);
    min[2] = Math.min(min[2], c.z);
    max[0] = Math.max(max[0], c.x);
    max[2] = Math.max(max[2], c.z);
  }
  if (!Number.isFinite(min[0])) return { min: [0, 0, 0], max: [1, 1, 1] };
  return { min, max };
}

/** Options from a query string such as `?zone=R&stage=5&state=abandoned&offset=12`. */
export function parseOptions(search: string): GalleryOptions {
  const p = new URLSearchParams(search);
  const o: GalleryOptions = { ...DEFAULT_OPTIONS };
  const zone = p.get('zone');
  if (
    zone === 'all' || zone === 'R' || zone === 'C' || zone === 'I' || zone === 'utility' || zone === 'civic' || zone === 'parks' ||
    zone === 'decor' || zone === 'waste' || zone === 'states' || zone === 'networks'
  ) {
    o.zone = zone;
  }
  const stage = p.get('stage');
  if (stage === 'all') o.stage = stage;
  else if (stage !== null && /^[1-8]$/.test(stage)) o.stage = Number(stage) as BuildingStage;
  const state = p.get('state');
  if (state === 'all' || state === 'active' || state === 'construction' || state === 'abandoned' || state === 'neglected') o.state = state;
  const offset = Number(p.get('offset'));
  if (Number.isInteger(offset) && offset >= 0) o.offset = offset;
  const perRow = Number(p.get('perRow'));
  if (Number.isInteger(perRow) && perRow >= 1 && perRow <= 24) o.perRow = perRow;
  return o;
}

export function formatOptions(o: GalleryOptions): string {
  const p = new URLSearchParams({ zone: o.zone, stage: String(o.stage), state: o.state, offset: String(o.offset), perRow: String(o.perRow) });
  return `?${p.toString()}`;
}
