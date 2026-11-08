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

/** Values of the `zone` layer. */
export const ZoneType = { None: 0, R: 1, C: 2, I: 3 } as const;
export type ZoneType = (typeof ZoneType)[keyof typeof ZoneType];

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

export type UtilityKind = 'power_plant' | 'water_pump';

export function isUtilityKind(value: unknown): value is UtilityKind {
  return value === 'power_plant' || value === 'water_pump';
}

export type BuildingKind = ZoneKey | UtilityKind;
export type BuildingLevel = 1 | 2 | 3;
/** Row of the per-stage balance tables: stage 1..3 of a 1×1 building, or `big` for a merged 2×2. */
export type StageKey = BuildingLevel | 'big';
export type BuildingState = 'construction' | 'active' | 'abandoned';

/** Map sizes offered by the new-game dialog and `?size=`. */
export type MapSize = 32 | 64 | 128;
