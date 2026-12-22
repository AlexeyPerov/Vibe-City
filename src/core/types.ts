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
 * Power and water buildings (GAME_DESIGN proto-3 §2, §14; proto-4 §1): four power plants, the water tower and
 * the pump, which produce for the networks, and the water treatment plant (proto-4, P4-00), which produces
 * nothing and cleans the water (P4-04). Until proto-4's lines and pipes (P4-01, P4-02) the producers feed the
 * road network they touch.
 */
export type UtilityKind = 'wind_turbine' | 'gas_plant' | 'coal_plant' | 'oil_plant' | 'water_tower' | 'water_pump' | 'water_treatment';
export const UTILITY_KINDS: readonly UtilityKind[] = [
  'wind_turbine',
  'gas_plant',
  'coal_plant',
  'oil_plant',
  'water_tower',
  'water_pump',
  'water_treatment',
];

const UTILITY_SET: ReadonlySet<string> = new Set(UTILITY_KINDS);

export function isUtilityKind(value: unknown): value is UtilityKind {
  return typeof value === 'string' && UTILITY_SET.has(value);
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
  | 'beach'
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
  'beach',
  'recycling_center',
  'waste_to_energy',
];

// Sets, not `includes`: every R/C/I building asks these through `catalogSpec` in the network and service passes (P4-09).
const CIVIC_SET: ReadonlySet<string> = new Set(CIVIC_KINDS);

export function isCivicKind(value: unknown): value is CivicKind {
  return typeof value === 'string' && CIVIC_SET.has(value);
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
 * Longest side of a building footprint in tiles (SC4 sizes 1 : 1: the water treatment plant is 7×6 since
 * proto-4, the other placeable kinds at most 4×4; R/C/I stand on lots up
 * to 8×8 — industry 8 deep, farms 8×8: GAME_DESIGN proto-5 §3, X22). Loaders reject anything larger.
 */
export const MAX_FOOTPRINT_SIDE = 8;

/**
 * The twelve SimCity 4 developer types (proto-5, GAME_DESIGN §2, BALANCE §10 P): homes R1–R3 (R§, R§§, R§§§), shops
 * Cs1–Cs3, offices Co2–Co3, farms IA, dirty industry ID, manufacturing IM, high-tech IHT. The order is canonical
 * (hashes, saves, tables keyed by type).
 */
export type DeveloperType = 'R1' | 'R2' | 'R3' | 'Cs1' | 'Cs2' | 'Cs3' | 'Co2' | 'Co3' | 'IA' | 'ID' | 'IM' | 'IHT';
export const DEVELOPER_TYPES: readonly DeveloperType[] = ['R1', 'R2', 'R3', 'Cs1', 'Cs2', 'Cs3', 'Co2', 'Co3', 'IA', 'ID', 'IM', 'IHT'];

export function isDeveloperType(value: unknown): value is DeveloperType {
  return typeof value === 'string' && (DEVELOPER_TYPES as readonly string[]).includes(value);
}

/** A value for each of the twelve developer types (P5-03: demand, tax rates, population by type). */
export type PerType<T> = Record<DeveloperType, T>;

/** A record with `make()` for every developer type, in the canonical order. */
export function perType<T>(make: (type: DeveloperType) => T): PerType<T> {
  return Object.fromEntries(DEVELOPER_TYPES.map((t) => [t, make(t)])) as PerType<T>;
}

/** The developer of a building: its type for R/C/I (P5-00), `none` for every other kind. */
export type Developer = DeveloperType | 'none';

/** The side of a building that faces its road (proto-5 lots, P5-02): north, east, south, west; 0 until then. */
export type Facing = 0 | 1 | 2 | 3;

/**
 * Terrain presets of a new map (proto-5, GAME_DESIGN §1, answer В3 «а»): flat land without water, hills, a coast,
 * a river, lakes. Only `flat` until P5-01 brings the generator.
 */
export type MapPreset = 'flat' | 'hills' | 'coast' | 'river' | 'lakes';
export const MAP_PRESETS: readonly MapPreset[] = ['flat', 'hills', 'coast', 'river', 'lakes'];

export function isMapPreset(value: unknown): value is MapPreset {
  return typeof value === 'string' && (MAP_PRESETS as readonly string[]).includes(value);
}

/**
 * City departments with a funding level (GAME_DESIGN proto-2 §4.1, proto-3 §3, proto-4 §5). Power and water
 * are departments since proto-4 (P4-00, DECISIONS P4-D07: SC4 utility departments, BALANCE §5); roads have none.
 */
export type Department = 'police' | 'fire' | 'education' | 'health' | 'parks' | 'waste' | 'power' | 'water';
export const DEPARTMENTS: readonly Department[] = ['police', 'fire', 'education', 'health', 'parks', 'waste', 'power', 'water'];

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
 * Departments that can strike (`economy.strikes`): the four services (proto-3, P3-02) and the utility
 * departments power, water and waste (proto-4, DECISIONS P4-D02 answer 4а; their rules — P4-05).
 */
export type StrikeDepartment = ServiceKind | 'power' | 'water' | 'waste';
export const STRIKE_DEPARTMENTS: readonly StrikeDepartment[] = [...SERVICE_KINDS, 'power', 'water', 'waste'];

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
 * Ordinances of proto-3 (GAME_DESIGN proto-3 §6) and Tourism Promotion of proto-5 (§5, P5-04), own ids.
 * `economy.ordinances` holds the enacted ones in this order. Their prices, conditions and effects are in
 * `core/sim/ordinances.ts`.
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
  | 'tourism_promotion'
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
  'tourism_promotion',
  'trash_presort',
  'water_saving',
  'youth_sports',
];

export function isOrdinanceId(value: unknown): value is OrdinanceId {
  return typeof value === 'string' && (ORDINANCE_IDS as readonly string[]).includes(value);
}

/**
 * The growth stage of an R/C/I building (`Building.stage`; 1 for every other kind): R and C 1–8, I 1–3, a farm 1
 * (GAME_DESIGN proto-5 §4, P5-02). The density of the lot is the upper bound (`stages.bands`).
 */
export type BuildingStage = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
export const MAX_STAGE = 8;

export function isBuildingStage(value: unknown): value is BuildingStage {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_STAGE;
}
export type BuildingState = 'construction' | 'active' | 'abandoned';
/**
 * Why a building is abandoned (`none` while it is not): ordinary decline (demand, requirements), a local fire,
 * and since proto-4 (P4-00) the end of a power plant's life (`explosion`, P4-03) or a pipe burst's sinkhole
 * (`sinkhole`, P4-05). Only R/C/I decline or burn; any other building is abandoned only as a ruin — exploded or
 * sunk (DECISIONS P4-D02 answers 2б and 3в).
 */
export type AbandonCause = 'none' | 'decline' | 'fire' | 'explosion' | 'sinkhole';
export const ABANDON_CAUSES: readonly AbandonCause[] = ['none', 'decline', 'fire', 'explosion', 'sinkhole'];
/** Causes a building other than R/C/I may be abandoned with: a ruin (proto-4). */
export const RUIN_CAUSES: readonly AbandonCause[] = ['explosion', 'sinkhole'];

/** Map sizes offered by the new-game dialog and `?size=`. */
export type MapSize = 32 | 64 | 128;
