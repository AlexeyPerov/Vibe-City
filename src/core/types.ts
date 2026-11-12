// Shared primitive types of the simulation core. Numeric codes are what the world layers store;
// string keys are what commands, balance tables and UI use.

/** Flat tile index: `y * width + x`. */
export type TileIndex = number;

export interface TileCoord {
  x: number;
  y: number;
}

/** Axis-aligned tile rectangle; `w`/`h` are sizes in tiles (≥ 1 for a non-empty rect). */
export interface TileRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Values of the `zone` layer. `Landfill` is a special zone (proto-2, P2-05): not R/C/I, never grows
 * buildings, has no density, pays no taxes; `zoneKeyOf` gives `null` for it.
 */
export const ZoneType = { None: 0, R: 1, C: 2, I: 3, Landfill: 4 } as const;
export type ZoneType = (typeof ZoneType)[keyof typeof ZoneType];
/** Largest valid value of the `zone` layer (loaders reject anything above). */
export const MAX_ZONE_TYPE = ZoneType.Landfill;

/** A zone tile that is R, C or I (the only zones with density, growth and taxes). */
export function isRciZone(zone: number): boolean {
  return zone === ZoneType.R || zone === ZoneType.C || zone === ZoneType.I;
}

/** Zone as named in commands, balance tables and UI. */
export type ZoneKey = 'R' | 'C' | 'I';
export const ZONE_KEYS: readonly ZoneKey[] = ['R', 'C', 'I'];

export function zoneTypeOf(key: ZoneKey): ZoneType {
  return ZoneType[key];
}

/** `null` for `ZoneType.None` or any value outside the layer's range. */
export function zoneKeyOf(zone: number): ZoneKey | null {
  return zone === ZoneType.R ? 'R' : zone === ZoneType.C ? 'C' : zone === ZoneType.I ? 'I' : null;
}

export function isZoneKey(value: unknown): value is ZoneKey {
  return value === 'R' || value === 'C' || value === 'I';
}

/** Values of the `road` layer. */
export const RoadType = { None: 0, Road: 1, Highway: 2 } as const;
export type RoadType = (typeof RoadType)[keyof typeof RoadType];

/**
 * Zone density (proto-2, GAME_DESIGN §1): the highest stage an R/C/I lot may reach, independent of
 * the zone and the building's stage. `none` on every tile that is not R/C/I (empty land, landfill).
 */
export type Density = 'none' | 'low' | 'medium' | 'high';
/** Densities a player can give an R/C/I zone. */
export type ZoneDensity = Exclude<Density, 'none'>;
export const ZONE_DENSITIES: readonly ZoneDensity[] = ['low', 'medium', 'high'];

/** Values of the `density` layer, in the order of `Density`. */
export const DensityCode = { none: 0, low: 1, medium: 2, high: 3 } as const satisfies Record<Density, number>;
export type DensityCode = (typeof DensityCode)[Density];
const DENSITY_BY_CODE: readonly Density[] = ['none', 'low', 'medium', 'high'];

/** `null` for a value outside the layer's range. */
export function densityOf(code: number): Density | null {
  return DENSITY_BY_CODE[code] ?? null;
}

export function isZoneDensity(value: unknown): value is ZoneDensity {
  return value === 'low' || value === 'medium' || value === 'high';
}

export type UtilityKind = 'power_plant' | 'water_pump';
export const UTILITY_KINDS: readonly UtilityKind[] = ['power_plant', 'water_pump'];

export function isUtilityKind(value: unknown): value is UtilityKind {
  return value === 'power_plant' || value === 'water_pump';
}

/**
 * Public buildings of proto-2 (GAME_DESIGN §2, §3, §5): parks, the four services and waste processing.
 * Placed by the player, never grown, no residents or jobs. The landfill is a zone, not one of these.
 */
export type CivicKind =
  | 'park'
  | 'plaza'
  | 'police_station'
  | 'fire_station'
  | 'school'
  | 'hospital'
  | 'recycling_center'
  | 'incinerator';
export const CIVIC_KINDS: readonly CivicKind[] = [
  'park',
  'plaza',
  'police_station',
  'fire_station',
  'school',
  'hospital',
  'recycling_center',
  'incinerator',
];

export function isCivicKind(value: unknown): value is CivicKind {
  return typeof value === 'string' && (CIVIC_KINDS as readonly string[]).includes(value);
}

export type BuildingKind = ZoneKey | UtilityKind | CivicKind;
export const BUILDING_KINDS: readonly BuildingKind[] = [...ZONE_KEYS, ...UTILITY_KINDS, ...CIVIC_KINDS];

export function isBuildingKind(value: unknown): value is BuildingKind {
  return isZoneKey(value) || isUtilityKind(value) || isCivicKind(value);
}

/** Kinds the player places with `placeBuilding` (everything except grown R/C/I). */
export type PlaceableKind = UtilityKind | CivicKind;

export function isPlaceableKind(value: unknown): value is PlaceableKind {
  return isUtilityKind(value) || isCivicKind(value);
}

/**
 * Three disjoint classes of buildings (ARCHITECTURE §1). Only `zone` buildings have stages, capacity,
 * taxes and growth; `utility` produces power or water; `civic` serves the city. Code that branches on
 * kinds must use these, never "anything but the two utilities is R/C/I".
 */
export type BuildingClass = 'zone' | 'utility' | 'civic';

export function buildingClassOf(kind: BuildingKind): BuildingClass {
  if (isZoneKey(kind)) return 'zone';
  return isUtilityKind(kind) ? 'utility' : 'civic';
}

/** City departments with a funding level (GAME_DESIGN §4.1). Roads, power and water have none. */
export type Department = 'police' | 'fire' | 'education' | 'health' | 'parks' | 'waste';
export const DEPARTMENTS: readonly Department[] = ['police', 'fire', 'education', 'health', 'parks', 'waste'];

export function isDepartment(value: unknown): value is Department {
  return typeof value === 'string' && (DEPARTMENTS as readonly string[]).includes(value);
}

/** The four city services with coverage and capacity (GAME_DESIGN §3). */
export type ServiceKind = 'police' | 'fire' | 'education' | 'health';
export const SERVICE_KINDS: readonly ServiceKind[] = ['police', 'fire', 'education', 'health'];

export type BuildingLevel = 1 | 2 | 3;
/**
 * Row of the per-stage balance tables of zone buildings: stage 1..3 of a 1×1, or `big` for a merged
 * 2×2. Only R/C/I have one (`stageKeyOf`); a 2×2 school or power plant is never `big`.
 */
export type StageKey = BuildingLevel | 'big';
export type BuildingState = 'construction' | 'active' | 'abandoned';
/** Why a building is abandoned (`none` while it is not): ordinary decline (demand, requirements) or a local fire. */
export type AbandonCause = 'none' | 'decline' | 'fire';
export const ABANDON_CAUSES: readonly AbandonCause[] = ['none', 'decline', 'fire'];

/** Map sizes offered by the new-game dialog and `?size=`. */
export type MapSize = 32 | 64 | 128;
