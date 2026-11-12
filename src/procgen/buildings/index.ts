// Procedural building generator: one pure function from a visual key to MeshData (D-18).
//
// Local frame: the footprint is [0, w] x [0, h] in XZ, y = 0 is the ground, the front
// (entrances, shopfronts) faces -Z. The renderer turns a building by 90°·k about the footprint
// centre to face its road, and caches meshes by key: the generator itself keeps no state.

import { fork, hash32 } from '../../core/rng.ts';
import { MeshBuilder, type MeshData } from '../mesh-data.ts';
import { abandonColor, pickScheme } from '../palette.ts';
import { COMMERCIAL_SMALL } from './commercial.ts';
import { COMMERCIAL_TALL } from './commercial-tall.ts';
import { constructionSite } from './construction.ts';
import type { Archetype, ArchetypeTable, Ctx, ZoneTier } from './context.ts';
import { INDUSTRIAL_SMALL } from './industrial.ts';
import { INDUSTRIAL_LARGE } from './industrial-large.ts';
import { RESIDENTIAL_SMALL } from './residential.ts';
import { RESIDENTIAL_TALL } from './residential-tall.ts';
import { UTILITY } from './utility.ts';

export type { ZoneTier } from './context.ts';

/** Same literals as `Building.kind` in the core (ARCHITECTURE §3.2). */
export type BuildingKind = 'R' | 'C' | 'I' | 'power_plant' | 'water_pump';
export type ZoneKind = 'R' | 'C' | 'I';
export type BuildingState = 'construction' | 'active' | 'abandoned';

/** Everything that changes how a building looks. */
export interface BuildingKey {
  readonly kind: BuildingKind;
  /** Stage 1-3 for R/C/I; service buildings use 1. */
  readonly level: 1 | 2 | 3;
  readonly w: 1 | 2;
  readonly h: 1 | 2;
  /** Appearance seed from the simulation RNG (uint32). */
  readonly variant: number;
  readonly state: BuildingState;
}

export type BuildingTier = ZoneTier | 'utility';

export const BUILDING_KINDS: readonly BuildingKind[] = ['R', 'C', 'I', 'power_plant', 'water_pump'];

/**
 * Whether the generator draws this core kind. Civic kinds of proto-2 (parks, services, waste
 * processing) get their archetypes with P2-08; until then the renderer leaves them out.
 */
export function isRenderableKind(kind: string): kind is BuildingKind {
  return (BUILDING_KINDS as readonly string[]).includes(kind);
}
export const ZONE_TIERS: readonly ZoneTier[] = [1, 2, 3, 'large'];
export const BUILDING_STATES: readonly BuildingState[] = ['active', 'construction', 'abandoned'];

/** Triangle budget per tier (T09). */
export const TRIANGLE_BUDGET: Readonly<Record<BuildingTier, number>> = { 1: 500, 2: 1000, 3: 1800, large: 3500, utility: 3000 };

/** Geometry stays at least this far inside the footprint edge (room for the sidewalk). */
export const FOOTPRINT_MARGIN = 0.05;

const ZONE_HEIGHT: Readonly<Record<ZoneTier, number>> = { 1: 0.8, 2: 1.6, 3: 3.2, large: 6 };
const UTILITY_HEIGHT: Readonly<Record<'power_plant' | 'water_pump', number>> = { power_plant: 6, water_pump: 1.6 };
/** No vertex of any building is higher (`heightLimit` of every key); chunk bounds use it (T19). */
export const MAX_BUILDING_HEIGHT = Math.max(...Object.values(ZONE_HEIGHT), ...Object.values(UTILITY_HEIGHT));

const TABLES: Readonly<Record<ZoneKind, ArchetypeTable>> = {
  R: { ...RESIDENTIAL_SMALL, ...RESIDENTIAL_TALL },
  C: { ...COMMERCIAL_SMALL, ...COMMERCIAL_TALL },
  I: { ...INDUSTRIAL_SMALL, ...INDUSTRIAL_LARGE },
};

const KIND_CODE: Readonly<Record<BuildingKind, number>> = { R: 1, C: 2, I: 3, power_plant: 4, water_pump: 5 };
const GEOMETRY_SALT = 0x6e0;
const PAINT_SALT = 0x9a1;

function isZone(kind: BuildingKind): kind is ZoneKind {
  return kind === 'R' || kind === 'C' || kind === 'I';
}

export function buildingTier(key: BuildingKey): BuildingTier {
  if (!isZone(key.kind)) return 'utility';
  return key.w === 2 ? 'large' : key.level;
}

/** Maximum height of any vertex for this key. */
export function heightLimit(key: BuildingKey): number {
  return isZone(key.kind) ? ZONE_HEIGHT[buildingTier(key) as ZoneTier] : UTILITY_HEIGHT[key.kind];
}

export function triangleBudget(key: BuildingKey): number {
  return TRIANGLE_BUDGET[buildingTier(key)];
}

/** Key for one zone tier, e.g. `zoneKey('C', 'large', 7)` is a 2x2 commercial building. */
export function zoneKey(kind: ZoneKind, tier: ZoneTier, variant: number, state: BuildingState = 'active'): BuildingKey {
  const large = tier === 'large';
  return { kind, level: large ? 3 : tier, w: large ? 2 : 1, h: large ? 2 : 1, variant, state };
}

export function utilityKey(kind: 'power_plant' | 'water_pump', variant: number, state: BuildingState = 'active'): BuildingKey {
  const size = kind === 'power_plant' ? 2 : 1;
  return { kind, level: 1, w: size, h: size, variant, state };
}

/** Seed of a key. The state is left out: an abandoned building keeps its shape. */
export function buildingSeed(key: BuildingKey): number {
  return hash32(KIND_CODE[key.kind], key.level, key.w, key.h, key.variant >>> 0);
}

function validate(key: BuildingKey): void {
  const bad = (why: string): never => {
    throw new RangeError(`generateBuilding: ${why} in ${JSON.stringify(key)}`);
  };
  if (key.w !== key.h || (key.w !== 1 && key.w !== 2)) bad('footprint must be 1x1 or 2x2');
  if (key.level !== 1 && key.level !== 2 && key.level !== 3) bad('level must be 1, 2 or 3');
  if (!Number.isInteger(key.variant)) bad('variant must be an integer');
  if (key.kind === 'power_plant' && key.w !== 2) bad('a power plant is 2x2');
  if (key.kind === 'water_pump' && key.w !== 1) bad('a water pump is 1x1');
  if (!(key.kind in KIND_CODE)) bad('unknown kind');
}

/** Archetype used for an active or abandoned building with this key. */
export function archetypeOf(key: BuildingKey): Archetype {
  if (!isZone(key.kind)) return UTILITY[key.kind];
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
  return key.state === 'abandoned' ? `${archetypeOf(key).name} (abandoned)` : archetypeOf(key).name;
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
    size: key.w,
    level: key.level,
    scheme: pickScheme(isZone(key.kind) ? key.kind : 'utility', seed),
    abandoned: key.state === 'abandoned',
    maxHeight: heightLimit(key),
    style: Math.floor((key.variant >>> 0) / archetypeTotal(key)),
  };
  if (key.state === 'construction') constructionSite(ctx);
  else archetypeOf(key).build(ctx);
  const mesh = b.build();
  if (ctx.abandoned) abandonColors(mesh);
  return mesh;
}

function abandonColors(mesh: MeshData): void {
  const c = mesh.colors;
  for (let i = 0; i < c.length; i += 4) {
    const [r, g, bl] = abandonColor([c[i]!, c[i + 1]!, c[i + 2]!]);
    c[i] = r;
    c[i + 1] = g;
    c[i + 2] = bl;
  }
}
