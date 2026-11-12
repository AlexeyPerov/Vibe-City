import { describe, expect, it } from 'vitest';
import {
  BUILDING_KINDS,
  buildingClassOf,
  CIVIC_KINDS,
  DensityCode,
  densityOf,
  DEPARTMENTS,
  isBuildingKind,
  isCivicKind,
  isPlaceableKind,
  isRciZone,
  isUtilityKind,
  isZoneDensity,
  isZoneKey,
  MAX_ZONE_TYPE,
  SERVICE_KINDS,
  UTILITY_KINDS,
  ZONE_KEYS,
  zoneKeyOf,
  ZoneType,
} from './types.ts';

describe('building classification (P2-00)', () => {
  it('splits every kind into exactly one of zone, utility and civic', () => {
    expect(BUILDING_KINDS).toEqual([...ZONE_KEYS, ...UTILITY_KINDS, ...CIVIC_KINDS]);
    expect(new Set(BUILDING_KINDS).size).toBe(BUILDING_KINDS.length);
    for (const kind of BUILDING_KINDS) {
      const flags = [isZoneKey(kind), isUtilityKind(kind), isCivicKind(kind)];
      expect(flags.filter(Boolean), kind).toHaveLength(1);
      expect(isBuildingKind(kind)).toBe(true);
    }
    expect(ZONE_KEYS.map(buildingClassOf)).toEqual(['zone', 'zone', 'zone']);
    expect(UTILITY_KINDS.map(buildingClassOf)).toEqual(['utility', 'utility']);
    expect(new Set(CIVIC_KINDS.map(buildingClassOf))).toEqual(new Set(['civic']));
  });

  it('civic kinds are never R/C/I and are placeable; R/C/I are not placeable', () => {
    for (const kind of CIVIC_KINDS) {
      expect(isZoneKey(kind), kind).toBe(false);
      expect(isPlaceableKind(kind), kind).toBe(true);
    }
    for (const kind of ZONE_KEYS) expect(isPlaceableKind(kind)).toBe(false);
    for (const bad of ['landfill', 'stadium', '', 1, null, undefined, 'r']) {
      expect(isBuildingKind(bad), String(bad)).toBe(false);
    }
  });

  it('the landfill is a zone value, not R/C/I and not a building kind', () => {
    expect(ZoneType.Landfill).toBe(MAX_ZONE_TYPE);
    expect(zoneKeyOf(ZoneType.Landfill)).toBeNull();
    expect(isRciZone(ZoneType.Landfill)).toBe(false);
    expect(isRciZone(ZoneType.None)).toBe(false);
    expect([ZoneType.R, ZoneType.C, ZoneType.I].every(isRciZone)).toBe(true);
    expect(isBuildingKind('landfill')).toBe(false);
  });

  it('density codes round-trip and only low/medium/high are zone densities', () => {
    for (const [name, code] of Object.entries(DensityCode)) expect(densityOf(code)).toBe(name);
    expect(densityOf(4)).toBeNull();
    expect(densityOf(-1)).toBeNull();
    expect(['low', 'medium', 'high'].every(isZoneDensity)).toBe(true);
    expect(isZoneDensity('none')).toBe(false);
  });

  it('six departments, four of them services', () => {
    expect(DEPARTMENTS).toEqual(['police', 'fire', 'education', 'health', 'parks', 'waste']);
    expect(SERVICE_KINDS.every((s) => (DEPARTMENTS as readonly string[]).includes(s))).toBe(true);
  });
});
