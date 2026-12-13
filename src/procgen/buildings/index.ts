// Procedural building generator: one pure function from a visual key to MeshData (D-18).
//
// Local frame: the footprint is [0, w] x [0, h] in XZ, y = 0 is the ground, the front
// (entrances, shopfronts) faces -Z. The renderer turns a building by 90°·k about the footprint
// centre — a growing building to its `facing` (an odd turn swaps the sides: a 1×3 lot facing east covers 3×1
// tiles), a placed one to its road (an oblong one only by 0 or 2) — and caches meshes by key: the generator
// itself keeps no state.
//
// Proto-5 (P5-02) grows R and C buildings through stages 1–8 and I through 1–3 on lots of 1×1 up to 4×6 (a farm
// 4×4…8×8): the key carries the stage and the lot in its own frame (`w` along the front, `h` deep). A 1×1 lot of
// stage 1–3 keeps its proto-2 archetype (the old stage of the same number), a 1×2 or 1×3 house or shop lot of those
// stages draws it on the front tile with a yard (`zone-lots.ts`), a stage-7 R or C lot a proto-2 2×2 tower on a plaza;
// every other lot gets the lot generators (`zone-frames.ts`, `industry-frames.ts`, `farms.ts`), a simple look until the
// final art (P5-07).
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
import {
  CIVIC_KINDS,
  isCivicKind,
  isUtilityKind,
  MAX_FOOTPRINT_SIDE,
  UTILITY_KINDS,
  type BuildingStage,
  type CivicKind,
  type PlaceableKind,
  type UtilityKind,
} from '../../core/types.ts';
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
import { constructionSite, type SiteSpec } from './construction.ts';
import { farmSite, FARMS } from './farms.ts';
import { I_LOTS } from './industry-frames.ts';
import { C_LOTS, lotBand, R_LOTS } from './zone-frames.ts';
import { onFrontTile, onPlaza } from './zone-lots.ts';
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
  /** Growth stage: R and C 1–8, I 1–3 (P5-02); a farm, utilities and civic buildings 1. */
  readonly stage: BuildingStage;
  /**
   * Footprint in tiles in the building's own frame: for R/C/I the lot, `w` along the front and `h` deep (1..8 each;
   * the renderer swaps them back for a lot facing east or west), for placed kinds the catalog size.
   */
  readonly w: number;
  readonly h: number;
  /** Appearance seed from the simulation RNG (uint32). */
  readonly variant: number;
  readonly state: BuildingState;
  /** A farm (an I building of the agriculture developer, IA): fields and a farmyard, stage 1. Present only when true. */
  readonly farm?: true;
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
 * How a growing building is drawn (P5-02): `tile` — a proto-2 archetype on a 1×1 lot of stage 1–3 (the old stage of the
 * same number); `front` — a house or shop of proto-2's stage 1 or 2 (stage 3 draws stage 2's: its towers would stand
 * above stage 4) on the front tile of a 1×N R or C lot with a yard behind; `plaza` — a proto-2 2×2 tower on a stage-7 R or C lot; `lot` —
 * the lot generators; `farm` — fields and a farmyard.
 */
export type ZoneLook = 'tile' | 'front' | 'plaza' | 'lot' | 'farm';

/**
 * Triangle-budget tiers: proto-2 zone tiers, the lots of growing buildings (budget by stage and size, `lotBudget`)
 * and farms, small utilities (wind turbine, water tower, pump) and the 4×4 power plants, civic buildings up to 2×2
 * and larger ones, 1×1 parks and larger parks.
 */
export type BuildingTier = ZoneTier | 'lot' | 'farm' | 'utility' | 'plant' | 'civic' | 'civic-large' | 'park' | 'park-large';
type FixedTier = Exclude<BuildingTier, 'lot' | 'farm'>;

export const ZONE_KINDS: readonly ZoneKind[] = ['R', 'C', 'I'];
export const BUILDING_KINDS: readonly BuildingKind[] = [...ZONE_KINDS, ...UTILITY_KINDS, ...CIVIC_KINDS];
export { CIVIC_KINDS, UTILITY_KINDS };

/** Whether the generator draws this core kind (every kind of the core). */
export function isRenderableKind(kind: string): kind is BuildingKind {
  return (BUILDING_KINDS as readonly string[]).includes(kind);
}
export const ZONE_TIERS: readonly ZoneTier[] = [1, 2, 3, 'large'];
/** Highest stage of each zone (as `BALANCE.stages.max`: R and C 8, I 3). */
export const TOP_STAGE: Readonly<Record<ZoneKind, BuildingStage>> = { R: 8, C: 8, I: 3 };
export const BUILDING_STATES: readonly BuildingState[] = ['active', 'construction', 'abandoned'];

/** Triangle budget per fixed tier (T09; civic and parks — P2-08; the SC4-sized kinds of proto-3). */
export const TRIANGLE_BUDGET: Readonly<Record<FixedTier, number>> = {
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

/**
 * Budget of a growing building's lot (P5-02): a base by stage plus a share per lot tile, so a stage-8 tower on 4×4 gets
 * about as many triangles per tile as a proto-2 stage-3 block. A house or shop on the front tile gets its tier's budget
 * and `YARD_PER_TILE` for each yard tile; a tower on a plaza the 2×2 budget and `PLAZA_PER_TILE` for each tile around it.
 */
const LOT_BUDGET: Readonly<Record<ZoneKind, readonly number[]>> = {
  R: [800, 800, 900, 1000, 1400, 1700, 1600, 2200],
  C: [800, 800, 900, 1000, 1400, 1700, 1600, 2200],
  I: [1000, 1200, 1500],
};
const LOT_PER_TILE = 120;
const YARD_PER_TILE = 250;
const PLAZA_PER_TILE = 150;
const FARM_BUDGET = 1500;
const FARM_PER_TILE = 50;

const ZONE_HEIGHT: Readonly<Record<ZoneTier, number>> = { 1: 0.8, 2: 1.6, 3: 3.2, large: 6 };
/** Height limits of the lot generators by stage (index 0 = stage 1): stage-8 towers reach 8.5 units, a farm's silo 1.3. */
const LOT_HEIGHT: Readonly<Record<ZoneKind, readonly number[]>> = {
  R: [1.0, 1.2, 1.4, 1.4, 2.0, 3.0, 4.6, 8.5],
  C: [1.0, 1.2, 1.4, 1.4, 2.0, 3.0, 4.6, 8.5],
  I: [1.6, 2.4, 3.4],
};
const FARM_HEIGHT = 1.3;
/** Floors of a site on a lot by stage (index 0 = stage 1), clamped to the height limit. */
const SITE_FLOORS: Readonly<Record<ZoneKind, readonly (readonly [number, number])[]>> = {
  R: [[1, 2], [2, 3], [2, 3], [3, 4], [4, 6], [6, 8], [8, 10], [10, 14]],
  C: [[1, 2], [2, 3], [2, 3], [3, 4], [4, 6], [6, 8], [8, 10], [10, 14]],
  I: [[1, 2], [2, 3], [2, 4]],
};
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
export const MAX_BUILDING_HEIGHT = Math.max(
  ...Object.values(ZONE_HEIGHT),
  ...Object.values(LOT_HEIGHT).flat(),
  FARM_HEIGHT,
  ...Object.values(PLACEABLE_HEIGHT),
);

/** The proto-2 archetypes: 1×1 lots of stage 1–3 (and 1×N house lots), 2×2 towers on stage-7 lots. */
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
/** Added to the I code in a farm's seed, so a farm and a factory of one lot never share a seed. */
const FARM_CODE = 0x100;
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

/** How a growing building's key is drawn (`ZoneLook`); `null` for a placed kind. */
export function zoneLookOf(key: BuildingKey): ZoneLook | null {
  if (!isZone(key.kind)) return null;
  if (key.farm) return 'farm';
  if (key.stage <= 3 && key.w === 1) {
    if (key.h === 1) return 'tile';
    if (key.kind !== 'I') return 'front';
  }
  if (key.stage === 7 && key.kind !== 'I' && key.w >= 2 && key.h >= 2) return 'plaza';
  return 'lot';
}

/** Proto-2 tier of a key drawn by an old 1×1 archetype: its stage on a 1×1 lot, at most stage 2 on the front tile. */
function tierOf(key: BuildingKey): 1 | 2 | 3 {
  if (key.stage <= 1) return 1;
  return key.stage === 2 || key.w * key.h > 1 ? 2 : 3;
}

export function buildingTier(key: BuildingKey): BuildingTier {
  const look = zoneLookOf(key);
  if (look === 'tile' || look === 'front') return tierOf(key);
  if (look === 'plaza') return 'large';
  if (look) return look;
  const area = key.w * key.h;
  if (isPark(key.kind)) return area === 1 ? 'park' : 'park-large';
  if (isCivicKind(key.kind)) return area <= 4 ? 'civic' : 'civic-large';
  return area >= 16 ? 'plant' : 'utility';
}

/** Maximum height of any vertex for this key. */
export function heightLimit(key: BuildingKey): number {
  if (key.ruin) return RUIN_HEIGHT;
  if (!isZone(key.kind)) return PLACEABLE_HEIGHT[key.kind];
  const look = zoneLookOf(key);
  if (look === 'farm') return FARM_HEIGHT;
  if (look === 'lot') return LOT_HEIGHT[key.kind][key.stage - 1]!;
  return ZONE_HEIGHT[buildingTier(key) as ZoneTier];
}

export function triangleBudget(key: BuildingKey): number {
  const tier = buildingTier(key);
  const area = key.w * key.h;
  switch (zoneLookOf(key)) {
    case 'front':
      return TRIANGLE_BUDGET[tier as ZoneTier] + YARD_PER_TILE * (area - 1);
    case 'plaza':
      return TRIANGLE_BUDGET.large + PLAZA_PER_TILE * (area - 4);
    case 'lot':
      return LOT_BUDGET[key.kind as ZoneKind][key.stage - 1]! + LOT_PER_TILE * area;
    case 'farm':
      return FARM_BUDGET + FARM_PER_TILE * area;
    default:
      return TRIANGLE_BUDGET[tier as FixedTier];
  }
}

/**
 * Key of a growing building of `stage` on a lot `[width along the front, depth]`, e.g. `zoneKey('C', 8, 7, 'active',
 * [4, 4])` is an office tower; a 1×1 lot by default.
 */
export function zoneKey(
  kind: ZoneKind,
  stage: number,
  variant: number,
  state: BuildingState = 'active',
  lot: readonly [number, number] = [1, 1],
): BuildingKey {
  return { kind, stage: stage as BuildingStage, w: lot[0], h: lot[1], variant, state };
}

/** Key of a farm on a lot (square, 4×4 up to 8×8). */
export function farmKey(variant: number, state: BuildingState = 'active', lot: readonly [number, number] = [6, 6]): BuildingKey {
  return { kind: 'I', stage: 1, w: lot[0], h: lot[1], variant, state, farm: true };
}

/** Key of a placed kind (utility or civic) at its catalog footprint. */
export function placedKey(kind: PlaceableKind, variant: number, state: BuildingState = 'active'): BuildingKey {
  return { kind, stage: 1, ...footprintOf(kind), variant, state };
}

export function utilityKey(kind: UtilityKind, variant: number, state: BuildingState = 'active'): BuildingKey {
  return placedKey(kind, variant, state);
}

export function civicKey(kind: CivicKind, variant: number, state: BuildingState = 'active'): BuildingKey {
  return placedKey(kind, variant, state);
}

/** Seed of a key. The state is left out: an abandoned building keeps its shape. */
export function buildingSeed(key: BuildingKey): number {
  return hash32(KIND_CODE[key.kind] + (key.farm ? FARM_CODE : 0), key.stage, key.w, key.h, key.variant >>> 0);
}

function validate(key: BuildingKey): void {
  const bad = (why: string): never => {
    throw new RangeError(`generateBuilding: ${why} in ${JSON.stringify(key)}`);
  };
  if (!(key.kind in KIND_CODE)) bad('unknown kind');
  const side = (v: number): boolean => Number.isInteger(v) && v >= 1 && v <= MAX_FOOTPRINT_SIDE;
  if (!side(key.w) || !side(key.h)) bad(`footprint sides must be 1..${MAX_FOOTPRINT_SIDE}`);
  if (!Number.isInteger(key.stage) || key.stage < 1) bad('stage must be a positive integer');
  if (!Number.isInteger(key.variant)) bad('variant must be an integer');
  if (isZone(key.kind)) {
    if (key.stage > TOP_STAGE[key.kind]) bad(`a ${key.kind} building has stages 1..${TOP_STAGE[key.kind]}`);
    if (key.farm && (key.kind !== 'I' || key.stage !== 1)) bad('a farm is an I building of stage 1');
  } else if (isPlaced(key.kind)) {
    const { w, h } = footprintOf(key.kind);
    // A beach may stand turned (2×3, facing east or west, P5-01): its archetype draws either.
    const turned = key.kind === 'beach' && key.w === h && key.h === w;
    if ((key.w !== w || key.h !== h) && !turned) bad(`a ${key.kind} is ${w}x${h}`);
    if (key.stage !== 1) bad('placed buildings have stage 1');
    if (key.farm) bad('only an I building is a farm');
  }
  if (key.burnt && key.state !== 'abandoned') bad('only an abandoned building is burnt');
  if (key.neglected && (key.state !== 'active' || !isPark(key.kind))) bad('only a finished park is neglected');
  if (key.ruin && key.state !== 'abandoned') bad('only an abandoned building is a ruin');
  if (key.ruin === 'explosion' && isZone(key.kind)) bad('a zone building does not explode');
  if (key.ruin && key.burnt) bad('a ruin is not burnt');
  if (key.wear !== undefined && (key.state !== 'active' || !isPlaced(key.kind) || placeableSpec(key.kind).life === null)) bad('only a finished kind with a life wears');
  if (key.wear !== undefined && key.wear !== 1 && key.wear !== 2) bad('wear must be 1 or 2');
}

/** The archetypes a zone key picks from by its variant. */
function zoneArchetypes(key: BuildingKey & { kind: ZoneKind }): readonly Archetype[] {
  const kind = key.kind;
  switch (zoneLookOf(key)) {
    case 'tile':
    case 'front':
      return TABLES[kind][tierOf(key)];
    case 'plaza':
      return TABLES[kind].large;
    case 'farm':
      return FARMS;
    default:
      return kind === 'I' ? I_LOTS[key.stage - 1]! : (kind === 'R' ? R_LOTS : C_LOTS)[lotBand(key.stage)]!;
  }
}

/** Archetype used for an active or abandoned building with this key. */
export function archetypeOf(key: BuildingKey): Archetype {
  if (!isZone(key.kind)) return PLACED[key.kind];
  const zone = key as BuildingKey & { kind: ZoneKind };
  const list = zoneArchetypes(zone);
  const archetype = list[(key.variant >>> 0) % list.length];
  if (!archetype) throw new Error(`no archetypes for ${key.kind} stage ${key.stage} ${key.w}x${key.h}`);
  const look = zoneLookOf(key);
  const kind = key.kind;
  if ((look === 'front' || look === 'plaza') && kind !== 'I') {
    const build = look === 'front' ? (ctx: Ctx) => onFrontTile(ctx, archetype, kind) : (ctx: Ctx) => onPlaza(ctx, archetype, kind, ZONE_HEIGHT.large);
    return { name: archetype.name, build };
  }
  return archetype;
}

function archetypeTotal(key: BuildingKey): number {
  return isZone(key.kind) ? zoneArchetypes(key as BuildingKey & { kind: ZoneKind }).length : 1;
}

/** Number of distinct proto-2 archetypes for a zone tier (for the gallery and tests). */
export function archetypeCount(kind: ZoneKind, tier: ZoneTier): number {
  return TABLES[kind][tier].length;
}

/** What a site of this key is building, when it is a growing building's lot (`constructionSite`). */
function siteSpecOf(key: BuildingKey): SiteSpec | undefined {
  const look = zoneLookOf(key);
  if (look !== 'lot' && look !== 'plaza') return undefined;
  return { floors: SITE_FLOORS[key.kind as ZoneKind][key.stage - 1]! };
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
    stage: key.stage,
    scheme: pickScheme(schemeOf(key.kind), seed),
    abandoned: key.state === 'abandoned',
    maxHeight: heightLimit(key),
    style: Math.floor((key.variant >>> 0) / archetypeTotal(key)),
  };
  if (key.ruin) ruinSite(ctx, key.ruin);
  else if (key.state !== 'construction') archetypeOf(key).build(ctx);
  else if (isPark(key.kind)) landscapingSite(ctx);
  else if (key.farm) farmSite(ctx);
  else constructionSite(ctx, siteSpecOf(key));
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
