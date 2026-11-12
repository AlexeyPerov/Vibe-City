import { describe, expect, it } from 'vitest';
import { CIVIC_KINDS, DEPARTMENTS, SERVICE_KINDS, UTILITY_KINDS } from '../types.ts';
import { BALANCE } from './balance.ts';
import { catalogSpec, EXPENSE_LINES, kindsOfDepartment, PLACEABLE_KINDS, placeableSpec, serviceBuildingKind } from './civic.ts';

describe('placeable catalog (P2-00)', () => {
  it('has one record for every utility and civic kind, none for R/C/I', () => {
    expect(PLACEABLE_KINDS).toEqual([...UTILITY_KINDS, ...CIVIC_KINDS]);
    for (const kind of PLACEABLE_KINDS) expect(placeableSpec(kind).kind).toBe(kind);
    for (const zone of ['R', 'C', 'I', 'landfill']) expect(catalogSpec(zone)).toBeNull();
  });

  it('keeps the utilities of the first prototype exactly', () => {
    for (const kind of UTILITY_KINDS) {
      const u = BALANCE.utilities[kind];
      expect(placeableSpec(kind)).toMatchObject({
        class: 'utility',
        w: u.w,
        h: u.h,
        cost: u.cost,
        upkeep: u.upkeep,
        capacity: u.capacity,
        powerUse: u.powerUse,
        waterUse: 0,
        buildDays: 0,
        department: null,
        demolishCost: Math.round(u.cost * BALANCE.costs.utilityDemolishShare),
      });
    }
    expect(placeableSpec('power_plant').expenseLine).toBe('power');
    expect(placeableSpec('water_pump').expenseLine).toBe('water');
  });

  it('civic footprints: park 1×1, everything else 2×2, never larger', () => {
    for (const kind of CIVIC_KINDS) {
      const { w, h } = placeableSpec(kind);
      expect([w, h], kind).toEqual(kind === 'park' ? [1, 1] : [2, 2]);
    }
  });

  it('every civic kind has a department that pays it, finite non-negative numbers and a road need', () => {
    for (const kind of CIVIC_KINDS) {
      const s = placeableSpec(kind);
      expect(s.class).toBe('civic');
      expect(DEPARTMENTS).toContain(s.department);
      expect(s.expenseLine).toBe(s.department);
      expect(EXPENSE_LINES).toContain(s.expenseLine);
      expect(s.needs.road).toBe(true);
      for (const n of [s.cost, s.upkeep, s.buildDays, s.powerUse, s.waterUse, s.capacity, s.radius, s.demolishCost]) {
        expect(Number.isInteger(n) && n >= 0, `${kind}: ${n}`).toBe(true);
      }
      expect(s.cost).toBeGreaterThan(0);
      expect(s.upkeep).toBeGreaterThan(0);
      expect(s.needs.power).toBe(s.powerUse > 0);
      expect(s.needs.water).toBe(s.waterUse > 0);
    }
  });

  it('maps services and departments to kinds', () => {
    expect(SERVICE_KINDS.map(serviceBuildingKind)).toEqual(['police_station', 'fire_station', 'school', 'hospital']);
    for (const service of SERVICE_KINDS) {
      const s = placeableSpec(serviceBuildingKind(service));
      expect(s.service).toBe(service);
      expect(s.capacity).toBeGreaterThan(0);
      expect(s.radius).toBeGreaterThan(0);
    }
    expect(kindsOfDepartment('parks')).toEqual(['park', 'plaza']);
    expect(kindsOfDepartment('waste')).toEqual(['recycling_center', 'incinerator']);
    expect(DEPARTMENTS.flatMap(kindsOfDepartment).sort()).toEqual([...CIVIC_KINDS].sort());
  });

  it('records are frozen: callers cannot change the catalog', () => {
    expect(Object.isFrozen(placeableSpec('school'))).toBe(true);
  });
});
