import { describe, expect, it } from 'vitest';
import { blankGame, HIGHWAY_ROW, run, stampBuilding } from '../rules/test-helpers.ts';
import { DensityCode, ZoneType } from '../types.ts';
import { DEFAULT_ZONE_DENSITY, densityAt, legacyDensityLayer, LEGACY_ZONE_DENSITY, setZone, zoneLayersIssue } from './density.ts';
import { createWorld, idx } from './world.ts';

describe('density layer (P2-00)', () => {
  it('a new map has no zones and no density, and the defaults follow GAME_DESIGN §1 and §6', () => {
    const state = blankGame();
    expect(state.world.density.every((d) => d === DensityCode.none)).toBe(true);
    expect(zoneLayersIssue(state.world)).toBeNull();
    expect(DEFAULT_ZONE_DENSITY).toBe('low');
    expect(LEGACY_ZONE_DENSITY).toBe('high');
  });

  it('setZone keeps density in step with the zone', () => {
    const world = createWorld(4, 4);
    expect(setZone(world, 0, ZoneType.R)).toBe(true);
    expect(densityAt(world, 0)).toBe('low');
    expect(setZone(world, 0, ZoneType.R)).toBe(false);
    expect(setZone(world, 0, ZoneType.R, 'high')).toBe(true);
    expect(densityAt(world, 0)).toBe('high');
    setZone(world, 1, ZoneType.Landfill, 'high');
    expect([world.zone[1], densityAt(world, 1)]).toEqual([ZoneType.Landfill, 'none']);
    setZone(world, 0, ZoneType.None);
    expect([world.zone[0], densityAt(world, 0)]).toEqual([ZoneType.None, 'none']);
    expect(zoneLayersIssue(world)).toBeNull();
  });

  it('zoning, dezoning, roads and utilities keep the layers consistent through commands', () => {
    const state = blankGame();
    const { world } = state;
    const at = (x: number, y: number) => idx(world, x, y);
    expect(run(state, { type: 'zone', rect: { x: 2, y: 8, w: 6, h: 2 }, zone: 'C' }).result.ok).toBe(true);
    expect(densityAt(world, at(2, 8))).toBe('low');
    run(state, { type: 'zone', rect: { x: 2, y: 8, w: 2, h: 1 }, zone: 'I' });
    expect(densityAt(world, at(2, 8))).toBe('low');
    run(state, { type: 'buildRoad', path: [{ x: 4, y: 8 }, { x: 4, y: 9 }] });
    expect([world.zone[at(4, 8)], densityAt(world, at(4, 8))]).toEqual([ZoneType.None, 'none']);
    run(state, { type: 'placeBuilding', kind: 'power_plant', x: 6, y: 8 });
    expect(densityAt(world, at(7, 9))).toBe('none');
    run(state, { type: 'dezone', rect: { x: 2, y: 9, w: 2, h: 1 } });
    expect(densityAt(world, at(3, 9))).toBe('none');
    expect(zoneLayersIssue(world)).toBeNull();
  });

  it('bulldozing a building keeps its zone and density', () => {
    const state = blankGame();
    const { world } = state;
    setZone(world, idx(world, 5, HIGHWAY_ROW + 2), ZoneType.R, 'medium');
    stampBuilding(state, { x: 5, y: HIGHWAY_ROW + 2 });
    run(state, { type: 'bulldoze', rect: { x: 5, y: HIGHWAY_ROW + 2, w: 1, h: 1 } });
    expect(densityAt(world, idx(world, 5, HIGHWAY_ROW + 2))).toBe('medium');
  });

  it('a v1 world gets high on R/C/I and none elsewhere', () => {
    const layer = legacyDensityLayer([ZoneType.None, ZoneType.R, ZoneType.C, ZoneType.I]);
    expect([...layer]).toEqual([0, 3, 3, 3]);
  });

  it('rejects unknown codes and density that disagrees with the zone', () => {
    const cases: [number, number, RegExp][] = [
      [7, 0, /unknown zone 7/],
      [ZoneType.R, 9, /unknown density 9/],
      [ZoneType.R, DensityCode.none, /zone 1 has density none/],
      [ZoneType.None, DensityCode.low, /zone none has density low/],
      [ZoneType.Landfill, DensityCode.high, /zone 4 has density high/],
    ];
    for (const [zone, density, message] of cases) {
      const world = createWorld(2, 2);
      world.zone[3] = zone;
      world.density[3] = density;
      expect(zoneLayersIssue(world)).toMatch(message);
    }
  });
});
