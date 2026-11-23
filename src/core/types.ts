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

/**
 * Power and water buildings of proto-3 (GAME_DESIGN proto-3 §2, §14): four power plants, the water tower
 * and the pump. They produce for the road network they touch (until proto-4's power lines and pipes).
 */
export type UtilityKind = 'wind_turbine' | 'gas_plant' | 'coal_plant' | 'oil_plant' | 'water_tower' | 'water_pump';
export const UTILITY_KINDS: readonly UtilityKind[] = ['wind_turbine', 'gas_plant', 'coal_plant', 'oil_plant', 'water_tower', 'water_pump'];

export function isUtilityKind(value: unknown): value is UtilityKind {
  return typeof value === 'string' && (UTILITY_KINDS as readonly string[]).includes(value);
}

/**
 * Public buildings of proto-3 (GAME_DESIGN proto-3 §2): three police buildings, two fire stations, two
 * schools, two health buildings, eight parks, recycling and the waste-to-energy plant. Placed by the
 * player, never grown, no residents or jobs. The landfill is a zone, not one of these. Several kinds
 * share a service: code asks `kindsOf(service)` (config/civic.ts), never "the" kind of a service.
 */
export type CivicKind =
  | 'police_post'
  | 'police_station'
  | 'police_headquarters'
  | 'fire_station'
  | 'fire_headquarters'
  | 'primary_school'
  | 'secondary_school'
  | 'clinic'
  | 'medical_center'
  | 'lawn'
  | 'park'
  | 'playground'
  | 'square'
  | 'green'
  | 'plaza'
  | 'large_park'
  | 'large_plaza'
  | 'recycling_center'
  | 'waste_to_energy';
export const CIVIC_KINDS: readonly CivicKind[] = [
  'police_post',
  'police_station',
  'police_headquarters',
  'fire_station',
  'fire_headquarters',
  'primary_school',
  'secondary_school',
  'clinic',
  'medical_center',
  'lawn',
  'park',
  'playground',
  'square',
  'green',
  'plaza',
  'large_park',
  'large_plaza',
  'recycling_center',
  'waste_to_energy',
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
 * kinds must use these, never "anything but the utilities is R/C/I".
 */
export type BuildingClass = 'zone' | 'utility' | 'civic';

export function buildingClassOf(kind: BuildingKind): BuildingClass {
  if (isZoneKey(kind)) return 'zone';
  return isUtilityKind(kind) ? 'utility' : 'civic';
}

/**
 * Longest side of a building footprint in tiles (proto-3: SC4 sizes 1 : 1, the largest placeable kinds
 * are 4×4; R/C/I are 1×1 or a merged 2×2). Loaders reject anything larger.
 */
export const MAX_FOOTPRINT_SIDE = 4;

/** City departments with a funding level (GAME_DESIGN §4.1). Roads, power and water have none. */
export type Department = 'police' | 'fire' | 'education' | 'health' | 'parks' | 'waste';
export const DEPARTMENTS: readonly Department[] = ['police', 'fire', 'education', 'health', 'parks', 'waste'];

export function isDepartment(value: unknown): value is Department {
  return typeof value === 'string' && (DEPARTMENTS as readonly string[]).includes(value);
}

/** The four city services with coverage (GAME_DESIGN proto-3 §10–§12); each has several building kinds. */
export type ServiceKind = 'police' | 'fire' | 'education' | 'health';
export const SERVICE_KINDS: readonly ServiceKind[] = ['police', 'fire', 'education', 'health'];

export function isServiceKind(value: unknown): value is ServiceKind {
  return value === 'police' || value === 'fire' || value === 'education' || value === 'health';
}

/**
 * Services that cover the city by a strength field (`core/sim/coverage-field.ts`, GAME_DESIGN proto-3
 * §10–§11): police since P3-05, fire since P3-06. They have no places: nothing is allocated to them.
 */
export type FieldService = 'police' | 'fire';
export const FIELD_SERVICES: readonly FieldService[] = ['police', 'fire'];

export function isFieldService(value: unknown): value is FieldService {
  return value === 'police' || value === 'fire';
}

/** Services whose places the proto-2 allocation shares out (`core/sim/service-allocation.ts`): schools and health. */
export type AllocatedService = Exclude<ServiceKind, FieldService>;
export const ALLOCATED_SERVICES: readonly AllocatedService[] = ['education', 'health'];

export function isAllocatedService(value: unknown): value is AllocatedService {
  return (ALLOCATED_SERVICES as readonly unknown[]).includes(value);
}

/**
 * Ordinances of proto-3 (GAME_DESIGN proto-3 §6), own ids. `economy.ordinances` holds the enacted ones
 * in this order. Their prices, conditions and effects are P3-04's (`core/sim/ordinances.ts`).
 */
export type OrdinanceId =
  | 'clean_air'
  | 'cpr_training'
  | 'curfew'
  | 'emission_checks'
  | 'free_clinics'
  | 'gambling'
  | 'landfill_gas'
  | 'neighborhood_watch'
  | 'paper_reduction'
  | 'power_saving'
  | 'smoke_detectors'
  | 'tire_recycling'
  | 'trash_presort'
  | 'water_saving'
  | 'youth_sports';
/** Every ordinance id, sorted: the order of `economy.ordinances`. */
export const ORDINANCE_IDS: readonly OrdinanceId[] = [
  'clean_air',
  'cpr_training',
  'curfew',
  'emission_checks',
  'free_clinics',
  'gambling',
  'landfill_gas',
  'neighborhood_watch',
  'paper_reduction',
  'power_saving',
  'smoke_detectors',
  'tire_recycling',
  'trash_presort',
  'water_saving',
  'youth_sports',
];

export function isOrdinanceId(value: unknown): value is OrdinanceId {
  return typeof value === 'string' && (ORDINANCE_IDS as readonly string[]).includes(value);
}

export type BuildingLevel = 1 | 2 | 3;
/**
 * Row of the per-stage balance tables of zone buildings: stage 1..3 of a 1×1, or `big` for a merged
 * 2×2. Only R/C/I have one (`stageKeyOf`); a 2×2 school or a 4×4 power plant is never `big`.
 */
export type StageKey = BuildingLevel | 'big';
export const STAGE_KEYS: readonly StageKey[] = [1, 2, 3, 'big'];
export type BuildingState = 'construction' | 'active' | 'abandoned';
/** Why a building is abandoned (`none` while it is not): ordinary decline (demand, requirements) or a local fire. */
export type AbandonCause = 'none' | 'decline' | 'fire';
export const ABANDON_CAUSES: readonly AbandonCause[] = ['none', 'decline', 'fire'];

/** Map sizes offered by the new-game dialog and `?size=`. */
export type MapSize = 32 | 64 | 128;
