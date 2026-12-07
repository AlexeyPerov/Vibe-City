// Procedural building generator: one pure function from a visual key to MeshData (D-18).
//
// Local frame: the footprint is [0, w] x [0, h] in XZ, y = 0 is the ground, the front
// (entrances, shopfronts) faces -Z. The renderer turns a building by 90°·k about the footprint
// centre to face its road (an oblong one only by 0 or 2, so its footprint stays w × h), and caches
// meshes by key: the generator itself keeps no state.
//
// Proto-3 (P3-00) replaces the proto-2 public buildings with the SC4-sized catalog of the core
// (GAME_DESIGN proto-3 §2, concept sheets in specs/proto-3/art): three police buildings, two fire
// stations, two schools, two health buildings, eight parks, four power plants, the water tower and
// pump, recycling and the waste-to-energy plant — 1×1 up to 4×4, some of them oblong (3×2, 1×2, 2×1).
// Footprints come from the catalog (`placeableSpec`), never from here. Placed kinds never grow (level
// 1) and are never abandoned by the simulation; a burnt-out zone building (abandoned by a local fire)
// keeps its shape and gets charred colours (`burnt`).

import { placeableSpec } from '../../core/config/civic.ts';
import { fork, hash32 } from '../../core/rng.ts';
import { CIVIC_KINDS, isCivicKind, isUtilityKind, MAX_FOOTPRINT_SIDE, UTILITY_KINDS, type CivicKind, type PlaceableKind, type UtilityKind } from '../../core/types.ts';
import { MeshBuilder, type MeshData, type Vec3 } from '../mesh-data.ts';
import { abandonColor, burntColor, neglectColor, pickScheme, wearColor } from '../palette.ts';
import { CIVIC_EDUCATION } from './civic-education.ts';
import { CIVIC_FIRE } from './civic-fire.ts';
import { CIVIC_HEALTH } from './civic-care.ts';
import { CIVIC_PARKS, landscapingSite } from './civic-parks.ts';
import { CIVIC_POLICE } from './civic-police.ts';
import { CIVIC_WASTE } from './civic-waste.ts';
import { COMMERCIAL_SMALL } from './commercial.ts';
import { COMMERCIAL_TALL } from './commercial-tall.ts';
import { constructionSite } from './construction.ts';
import type { Archetype, ArchetypeTable, Ctx, ZoneTier } from './context.ts';
import { INDUSTRIAL_SMALL } from './industrial.ts';
import { INDUSTRIAL_LARGE } from './industrial-large.ts';
import { RESIDENTIAL_SMALL } from './residential.ts';
import { RESIDENTIAL_TALL } from './residential-tall.ts';
import { POWER_PLANTS, powerPlantStackTops, type ThermalPlant } from './utility-power.ts';
import { wasteToEnergyStackTop } from './civic-waste.ts';
import { WATER_WORKS } from './utility.ts';
import { RUIN_HEIGHT, ruinSite, type RuinCause } from './ruins.ts';

export type { RuinCause } from './ruins.ts';

export type { ZoneTier } from './context.ts';
export { wasteToEnergyStackTop } from './civic-waste.ts';
export { powerPlantStackTops, type ThermalPlant } from './utility-power.ts';
export type { CivicKind, PlaceableKind, UtilityKind } from '../../core/types.ts';

export type ZoneKind = 'R' | 'C' | 'I';
/** Same literals as `Building.kind` in the core (ARCHITECTURE §3.2, proto-3 §1). */
export type BuildingKind = ZoneKind | UtilityKind | CivicKind;
export type BuildingState = 'construction' | 'active' | 'abandoned';

/** Everything that changes how a building looks. */
export interface BuildingKey {
  readonly kind: BuildingKind;
  /** Stage 1-3 for R/C/I; utilities and civic buildings use 1. */
  readonly level: 1 | 2 | 3;
  /** Footprint in tiles along X and Z: 1×1 or 2×2 for R/C/I, the catalog size for placed kinds. */
  readonly w: number;
  readonly h: number;
  /** Appearance seed from the simulation RNG (uint32). */
  readonly variant: number;
  readonly state: BuildingState;
  /** Abandoned after a local fire (`abandonCause: 'fire'`): charred instead of dusty. Present only when true. */
  readonly burnt?: true;
  /**
   * A finished park while parks funding is below 60 % (P3-12): the same mesh, dried out and grimy (colours only).
   * Present only when true; only parks have it.
   */
  readonly neglected?: true;
  /**
   * A plant or water building aging (P4-06, wear of P4-03): 1 — condition below 50 %, 2 — below 10 %; soot and rust
   * on the same mesh (colours only). Present only for a finished kind with a life.
   */
  readonly wear?: 1 | 2;
  /**
   * What is left of a building the city did not clear (P4-06): a placed kind that exploded or any building a sinkhole
   * swallowed (P4-05). Drawn as a ruin of its footprint instead of the building. Only with `abandoned`.
   */
  readonly ruin?: RuinCause;
}

/**
 * Triangle-budget tiers: zone stages, small utilities (wind turbine, water tower, pump) and the 4×4
 * power plants, civic buildings up to 2×2 and larger ones, 1×1 parks and larger parks.
 */
export type BuildingTier = ZoneTier | 'utility' | 'plant' | 'civic' | 'civic-large' | 'park' | 'park-large';

export const ZONE_KINDS: readonly ZoneKind[] = ['R', 'C', 'I'];
export const BUILDING_KINDS: readonly BuildingKind[] = [...ZONE_KINDS, ...UTILITY_KINDS, ...CIVIC_KINDS];
export { CIVIC_KINDS, UTILITY_KINDS };

/** Whether the generator draws this core kind (every kind of the core). */
export function isRenderableKind(kind: string): kind is BuildingKind {
  return (BUILDING_KINDS as readonly string[]).includes(kind);
}
export const ZONE_TIERS: readonly ZoneTier[] = [1, 2, 3, 'large'];
export const BUILDING_STATES: readonly BuildingState[] = ['active', 'construction', 'abandoned'];

/** Triangle budget per tier (T09; civic and parks — P2-08; the SC4-sized kinds of proto-3). */
export const TRIANGLE_BUDGET: Readonly<Record<BuildingTier, number>> = {
  1: 500,
  2: 1000,
  3: 1800,
  large: 3500,
  utility: 3000,
  plant: 4500,
  civic: 3500,
  'civic-large': 4500,
  park: 1200,
  'park-large': 4000,
};

/** Geometry stays at least this far inside the footprint edge (room for the sidewalk). */
export const FOOTPRINT_MARGIN = 0.05;

const ZONE_HEIGHT: Readonly<Record<ZoneTier, number>> = { 1: 0.8, 2: 1.6, 3: 3.2, large: 6 };
/**
 * Height limits of the placed kinds: a kiosk below a station below a headquarters, low parks, a
 * hospital tower, the tall stacks of the coal plant and the waste-to-energy plant.
 */
const PLACEABLE_HEIGHT: Readonly<Record<PlaceableKind, number>> = {
  police_post: 0.75,
  police_station: 1.25,
  police_headquarters: 2.45,
  fire_station: 1.6,
  fire_headquarters: 2.0,
  primary_school: 1.25,
  secondary_school: 1.45,
  clinic: 1.15,
  medical_center: 2.6,
  lawn: 0.8,
  park: 0.8,
  playground: 0.6,
  square: 0.75,
  green: 1.0,
  plaza: 0.9,
  large_park: 1.1,
  large_plaza: 1.2,
  beach: 0.5,
  recycling_center: 1.0,
  waste_to_energy: 5.0,
  wind_turbine: 3.0,
  gas_plant: 3.0,
  coal_plant: 6.0,
  oil_plant: 4.0,
  water_tower: 1.45,
  water_pump: 0.6,
  water_treatment: 0.8,
};
/** No vertex of any building is higher (`heightLimit` of every key); chunk bounds use it (T19). */
export const MAX_BUILDING_HEIGHT = Math.max(...Object.values(ZONE_HEIGHT), ...Object.values(PLACEABLE_HEIGHT));

const TABLES: Readonly<Record<ZoneKind, ArchetypeTable>> = {
  R: { ...RESIDENTIAL_SMALL, ...RESIDENTIAL_TALL },
  C: { ...COMMERCIAL_SMALL, ...COMMERCIAL_TALL },
  I: { ...INDUSTRIAL_SMALL, ...INDUSTRIAL_LARGE },
};

const PLACED: Readonly<Record<PlaceableKind, Archetype>> = {
  ...CIVIC_POLICE,
  ...CIVIC_FIRE,
  ...CIVIC_EDUCATION,
  ...CIVIC_HEALTH,
  ...CIVIC_PARKS,
  ...CIVIC_WASTE,
  ...POWER_PLANTS,
  ...WATER_WORKS,
};

/** Seed codes of the kinds: stable, never reused (successors of proto-2 kinds keep their codes). */
const KIND_CODE: Readonly<Record<BuildingKind, number>> = {
  R: 1,
  C: 2,
  I: 3,
  coal_plant: 4,
  water_pump: 5,
  park: 6,
  plaza: 7,
  police_station: 8,
  fire_station: 9,
  primary_school: 10,
  clinic: 11,
  recycling_center: 12,
  waste_to_energy: 13,
  wind_turbine: 14,
  gas_plant: 15,
  oil_plant: 16,
  water_tower: 17,
  lawn: 18,
  playground: 19,
  square: 20,
  green: 21,
  large_park: 22,
  large_plaza: 23,
  police_post: 24,
  police_headquarters: 25,
  fire_headquarters: 26,
  secondary_school: 27,
  medical_center: 28,
  water_treatment: 29,
  beach: 30,
};
const GEOMETRY_SALT = 0x6e0;
const PAINT_SALT = 0x9a1;

function isZone(kind: BuildingKind): kind is ZoneKind {
  return kind === 'R' || kind === 'C' || kind === 'I';
}

function isPlaced(kind: BuildingKind): kind is PlaceableKind {
  return isUtilityKind(kind) || isCivicKind(kind);
}

export function isCivicVisual(kind: BuildingKind): kind is CivicKind {
  return isCivicKind(kind);
}

/** Footprint of a placed kind in tiles, from the core catalog (long side along X). */
export function footprintOf(kind: PlaceableKind): { w: number; h: number } {
  const { w, h } = placeableSpec(kind);
  return { w, h };
}

/** Parks are drawn with lawn and trees and built as landscaping, not as a frame. */
export function isPark(kind: BuildingKind): boolean {
  return isCivicKind(kind) && placeableSpec(kind).role === 'parks';
}

export function buildingTier(key: BuildingKey): BuildingTier {
  if (isZone(key.kind)) return key.w === 2 ? 'large' : key.level;
  const area = key.w * key.h;
  if (isPark(key.kind)) return area === 1 ? 'park' : 'park-large';
  if (isCivicKind(key.kind)) return area <= 4 ? 'civic' : 'civic-large';
  return area >= 16 ? 'plant' : 'utility';
}

/** Maximum height of any vertex for this key. */
export function heightLimit(key: BuildingKey): number {
  if (key.ruin) return RUIN_HEIGHT;
  return isZone(key.kind) ? ZONE_HEIGHT[buildingTier(key) as ZoneTier] : PLACEABLE_HEIGHT[key.kind];
}

export function triangleBudget(key: BuildingKey): number {
  return TRIANGLE_BUDGET[buildingTier(key)];
}

/** Key for one zone tier, e.g. `zoneKey('C', 'large', 7)` is a 2x2 commercial building. */
export function zoneKey(kind: ZoneKind, tier: ZoneTier, variant: number, state: BuildingState = 'active'): BuildingKey {
  const large = tier === 'large';
  return { kind, level: large ? 3 : tier, w: large ? 2 : 1, h: large ? 2 : 1, variant, state };
}

/** Key of a placed kind (utility or civic) at its catalog footprint. */
export function placedKey(kind: PlaceableKind, variant: number, state: BuildingState = 'active'): BuildingKey {
  return { kind, level: 1, ...footprintOf(kind), variant, state };
}

export function utilityKey(kind: UtilityKind, variant: number, state: BuildingState = 'active'): BuildingKey {
  return placedKey(kind, variant, state);
}

export function civicKey(kind: CivicKind, variant: number, state: BuildingState = 'active'): BuildingKey {
  return placedKey(kind, variant, state);
}

/** Seed of a key. The state is left out: an abandoned building keeps its shape. */
export function buildingSeed(key: BuildingKey): number {
  return hash32(KIND_CODE[key.kind], key.level, key.w, key.h, key.variant >>> 0);
}

function validate(key: BuildingKey): void {
  const bad = (why: string): never => {
    throw new RangeError(`generateBuilding: ${why} in ${JSON.stringify(key)}`);
  };
  if (!(key.kind in KIND_CODE)) bad('unknown kind');
  const side = (v: number): boolean => Number.isInteger(v) && v >= 1 && v <= MAX_FOOTPRINT_SIDE;
  if (!side(key.w) || !side(key.h)) bad(`footprint sides must be 1..${MAX_FOOTPRINT_SIDE}`);
  if (key.level !== 1 && key.level !== 2 && key.level !== 3) bad('level must be 1, 2 or 3');
  if (!Number.isInteger(key.variant)) bad('variant must be an integer');
  if (isZone(key.kind)) {
    if (key.w !== key.h || key.w > 2) bad('a zone building is 1x1 or 2x2');
  } else if (isPlaced(key.kind)) {
    const { w, h } = footprintOf(key.kind);
    // A beach may stand turned (2×3, facing east or west, P5-01): its archetype draws either.
    const turned = key.kind === 'beach' && key.w === h && key.h === w;
    if ((key.w !== w || key.h !== h) && !turned) bad(`a ${key.kind} is ${w}x${h}`);
    if (key.level !== 1) bad('placed buildings have level 1');
  }
  if (key.burnt && key.state !== 'abandoned') bad('only an abandoned building is burnt');
  if (key.neglected && (key.state !== 'active' || !isPark(key.kind))) bad('only a finished park is neglected');
  if (key.ruin && key.state !== 'abandoned') bad('only an abandoned building is a ruin');
  if (key.ruin === 'explosion' && isZone(key.kind)) bad('a zone building does not explode');
  if (key.ruin && key.burnt) bad('a ruin is not burnt');
  if (key.wear !== undefined && (key.state !== 'active' || !isPlaced(key.kind) || placeableSpec(key.kind).life === null)) bad('only a finished kind with a life wears');
  if (key.wear !== undefined && key.wear !== 1 && key.wear !== 2) bad('wear must be 1 or 2');
}

/** Archetype used for an active or abandoned building with this key. */
export function archetypeOf(key: BuildingKey): Archetype {
  if (!isZone(key.kind)) return PLACED[key.kind];
  const list = TABLES[key.kind][buildingTier(key) as ZoneTier];
  const archetype = list[(key.variant >>> 0) % list.length];
  if (!archetype) throw new Error(`no archetypes for ${key.kind} tier ${buildingTier(key)}`);
  return archetype;
}

function archetypeTotal(key: BuildingKey): number {
  return isZone(key.kind) ? TABLES[key.kind][buildingTier(key) as ZoneTier].length : 1;
}

/** Number of distinct archetypes for a zone tier (for the gallery and tests). */
export function archetypeCount(kind: ZoneKind, tier: ZoneTier): number {
  return TABLES[kind][tier].length;
}

/** Display name: archetype, or "construction site". */
export function describeBuilding(key: BuildingKey): string {
  if (key.state === 'construction') return 'construction site';
  if (key.ruin) return `${archetypeOf(key).name} (${key.ruin === 'explosion' ? 'exploded' : 'sinkhole'})`;
  if (key.state === 'abandoned') return `${archetypeOf(key).name} (${key.burnt ? 'burnt out' : 'abandoned'})`;
  if (key.wear) return `${archetypeOf(key).name} (${key.wear === 1 ? 'aging' : 'worn out'})`;
  return key.neglected ? `${archetypeOf(key).name} (run-down)` : archetypeOf(key).name;
}

function schemeOf(kind: BuildingKind): 'R' | 'C' | 'I' | 'utility' | 'civic' {
  if (isZone(kind)) return kind;
  return isCivicKind(kind) ? 'civic' : 'utility';
}

/**
 * Where a smoking building lets smoke out (P3-12), in its local frame: the stacks of a thermal plant, the stack of
 * the waste-to-energy plant. Pure functions of the variant, like the stacks the generator draws.
 */
export function smokeStackTops(kind: ThermalPlant | 'waste_to_energy', variant: number): Vec3[] {
  return kind === 'waste_to_energy' ? [wasteToEnergyStackTop(variant)] : powerPlantStackTops(kind, variant);
}

/** Pure and deterministic: equal keys give byte-identical arrays. */
export function generateBuilding(key: BuildingKey): MeshData {
  validate(key);
  const seed = buildingSeed(key);
  const b = new MeshBuilder();
  const ctx: Ctx = {
    b,
    rng: fork(seed, GEOMETRY_SALT),
    paint: fork(seed, PAINT_SALT),
    w: key.w,
    h: key.h,
    level: key.level,
    scheme: pickScheme(schemeOf(key.kind), seed),
    abandoned: key.state === 'abandoned',
    maxHeight: heightLimit(key),
    style: Math.floor((key.variant >>> 0) / archetypeTotal(key)),
  };
  if (key.ruin) ruinSite(ctx, key.ruin);
  else if (key.state !== 'construction') archetypeOf(key).build(ctx);
  else if (isPark(key.kind)) landscapingSite(ctx);
  else constructionSite(ctx);
  const mesh = b.build();
  // A ruin has its own colours (soot, earth): it is not recoloured as a dusty abandoned building.
  if (ctx.abandoned && !key.ruin) recolor(mesh, key.burnt ? burntColor : abandonColor);
  if (key.wear) {
    const stage = key.wear;
    recolor(mesh, (c) => wearColor(stage, c));
  }
  // A run-down park keeps every vertex (P3-12): the renderer recolours a drawn chunk in place when parks funding
  // crosses 60 %, instead of rebuilding it.
  if (key.neglected) recolor(mesh, neglectColor);
  return mesh;
}

function recolor(mesh: MeshData, fn: (c: readonly [number, number, number]) => readonly [number, number, number]): void {
  const c = mesh.colors;
  for (let i = 0; i < c.length; i += 4) {
    const [r, g, bl] = fn([c[i]!, c[i + 1]!, c[i + 2]!]);
    c[i] = r;
    c[i + 1] = g;
    c[i + 2] = bl;
  }
}
