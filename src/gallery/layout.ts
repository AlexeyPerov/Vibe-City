// Gallery layout: which keys to show and where (pure, no Babylon). It also generates the meshes,
// because band spacing depends on how tall the buildings actually are.
//
// The camera looks from +X/-Z (game iso view), so screen-right is the world (1, 0, 1) diagonal and
// "into the screen" is (-1, 0, 1). Zones are groups side by side along screen-right; stages are
// bands stacked into the screen, tallest at the back, so no band hides the one in front of it.

import { meshBounds, type MeshData } from '../procgen/mesh-data.ts';
import {
  CIVIC_KINDS,
  civicKey,
  generateBuilding,
  heightLimit,
  triangleBudget,
  utilityKey,
  zoneKey,
  type BuildingKey,
  type BuildingState,
  type CivicKind,
  type ZoneKind,
  type ZoneTier,
} from '../procgen/buildings/index.ts';

/**
 * `decor` switches to the decor section (decor-layout.ts), `waste` to the waste section
 * (waste-layout.ts, P2-08); stage and state do not apply there. `civic` shows the public buildings of
 * proto-2, one row per kind (stage does not apply; they are never abandoned).
 */
export type ZoneFilter = 'all' | ZoneKind | 'utility' | 'civic' | 'decor' | 'waste';
export type TierFilter = 'all' | ZoneTier;
export type StateFilter = 'all' | BuildingState;

export interface GalleryOptions {
  zone: ZoneFilter;
  tier: TierFilter;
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

export const DEFAULT_OPTIONS: GalleryOptions = { zone: 'all', tier: 'all', state: 'active', offset: 0, perRow: 6 };

const ZONE_NAMES: Record<ZoneKind, string> = { R: 'Residential', C: 'Commercial', I: 'Industrial' };
export const CIVIC_NAMES: Record<CivicKind, string> = {
  park: 'Park',
  plaza: 'Plaza',
  police_station: 'Police station',
  fire_station: 'Fire station',
  school: 'School',
  hospital: 'Hospital',
  recycling_center: 'Recycling center',
  incinerator: 'Incinerator',
};
const TIER_NAMES: Record<string, string> = { 1: 'Stage 1', 2: 'Stage 2', 3: 'Stage 3', large: '2×2' };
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
  make: (variant: number) => BuildingKey;
}

function stateSuffix(states: readonly BuildingState[], state: BuildingState): string {
  return states.length > 1 || state !== 'active' ? ` · ${state}` : '';
}

function rowSpecs(o: GalleryOptions): RowSpec[] {
  const states = o.state === 'all' ? STATES : [o.state];
  const specs: RowSpec[] = [];
  const zones: ZoneKind[] = o.zone === 'R' || o.zone === 'C' || o.zone === 'I' ? [o.zone] : o.zone === 'all' ? ['R', 'C', 'I'] : [];
  const tiers: ZoneTier[] = o.tier === 'all' ? [1, 2, 3, 'large'] : [o.tier];
  // One stage in one state: zones become rows (R above C above I) for a side-by-side comparison.
  const zonesAsRows = tiers.length === 1 && states.length === 1;
  for (const zone of zones) {
    for (const tier of tiers) {
      for (const state of states) {
        const bandLabel = `${TIER_NAMES[tier]}${stateSuffix(states, state)}`;
        specs.push(
          zonesAsRows
            ? { group: 'zones', groupLabel: '', band: zone, bandLabel: `${ZONE_NAMES[zone]} · ${bandLabel}`, make: (v) => zoneKey(zone, tier, v, state) }
            : { group: zone, groupLabel: ZONE_NAMES[zone], band: `${tier}|${state}`, bandLabel, make: (v) => zoneKey(zone, tier, v, state) },
        );
      }
    }
  }
  // Service buildings join the overview (in the stage 2 and 2x2 bands) or show on their own.
  const alone = o.zone === 'utility';
  if (alone || (o.zone === 'all' && o.tier === 'all')) {
    for (const kind of ['water_pump', 'power_plant'] as const) {
      const name = kind === 'water_pump' ? 'Water pump' : 'Power plant';
      for (const state of states) {
        specs.push({
          group: 'utility',
          groupLabel: 'Service',
          band: alone ? `${kind}|${state}` : `${kind === 'water_pump' ? 2 : 'large'}|${state}`,
          bandLabel: `${name}${stateSuffix(states, state)}`,
          make: (v) => utilityKey(kind, v, state),
        });
      }
    }
  }
  if (o.zone === 'civic') {
    // Civic buildings are never abandoned: "all three" shows them finished and under construction.
    const civicStates = o.state === 'all' ? (['active', 'construction'] as const) : [o.state];
    for (const kind of CIVIC_KINDS) {
      for (const state of civicStates) {
        specs.push({
          group: 'civic',
          groupLabel: 'Civic',
          band: `${kind}|${state}`,
          bandLabel: `${CIVIC_NAMES[kind]}${stateSuffix(civicStates, state)}`,
          make: (v) => civicKey(kind, v, state),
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
  size: number;
}

export function layoutGallery(o: GalleryOptions): GalleryLayout {
  const built: BuiltRow[] = rowSpecs(o).map((spec) => {
    const keys = Array.from({ length: o.perRow }, (_, i) => spec.make(o.offset + i));
    const meshes = keys.map(generateBuilding);
    const height = Math.max(0, ...meshes.map((m) => meshBounds(m).max[1]));
    return { spec, keys, meshes, height, size: keys[0]!.w };
  });

  // Groups side by side, in order of first appearance.
  const groups = [...new Set(built.map((r) => r.spec.group))];
  const groupStart = new Map<string, number>();
  const groupWidth = new Map<string, number>();
  let cursor = 0;
  for (const g of groups) {
    const width = Math.max(...built.filter((r) => r.spec.group === g).map((r) => o.perRow * (r.size + ITEM_GAP) - ITEM_GAP));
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
    const pitch = r.size + ITEM_GAP;
    const items = r.keys.map((key, c) => ({ key, mesh: r.meshes[c]!, x: start + c * pitch - dd, z: start + c * pitch + dd }));
    const first = r.keys[0]!;
    return { items, budget: triangleBudget(first), heightLimit: heightLimit(first), height: r.height };
  });

  const single = groups.length === 1;
  const captions: Caption[] = [];
  for (const band of bands) {
    const dd = depth.get(band.id)!;
    const first = band.rows.reduce((a, b) => (groupStart.get(a.spec.group)! <= groupStart.get(b.spec.group)! ? a : b));
    const start = groupStart.get(first.spec.group)!;
    const text = single && first.spec.groupLabel ? `${first.spec.groupLabel} · ${first.spec.bandLabel}` : first.spec.bandLabel;
    const budget = triangleBudget(first.keys[0]!);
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

/** Options from a query string such as `?zone=R&tier=2&state=abandoned&offset=12`. */
export function parseOptions(search: string): GalleryOptions {
  const p = new URLSearchParams(search);
  const o: GalleryOptions = { ...DEFAULT_OPTIONS };
  const zone = p.get('zone');
  if (zone === 'all' || zone === 'R' || zone === 'C' || zone === 'I' || zone === 'utility' || zone === 'civic' || zone === 'decor' || zone === 'waste') o.zone = zone;
  const tier = p.get('tier');
  if (tier === 'all' || tier === 'large') o.tier = tier;
  else if (tier === '1' || tier === '2' || tier === '3') o.tier = Number(tier) as 1 | 2 | 3;
  const state = p.get('state');
  if (state === 'all' || state === 'active' || state === 'construction' || state === 'abandoned') o.state = state;
  const offset = Number(p.get('offset'));
  if (Number.isInteger(offset) && offset >= 0) o.offset = offset;
  const perRow = Number(p.get('perRow'));
  if (Number.isInteger(perRow) && perRow >= 1 && perRow <= 24) o.perRow = perRow;
  return o;
}

export function formatOptions(o: GalleryOptions): string {
  const p = new URLSearchParams({ zone: o.zone, tier: String(o.tier), state: o.state, offset: String(o.offset), perRow: String(o.perRow) });
  return `?${p.toString()}`;
}
