import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { kindsOfDepartment, placeableSpec } from '../config/civic.ts';
import { blankGame, HIGHWAY_ROW, stampBuilding } from '../rules/test-helpers.ts';
import type { GameState } from '../state.ts';
import type { Building } from '../world/buildings.ts';
import { idx } from '../world/world.ts';
import {
  footprintDistance,
  isParkBuilding,
  parkBonusAt,
  parkBonusOf,
  parkEffectAt,
  parkField,
  parkShare,
  parkStatus,
  PARK_KINDS,
  workingParkIds,
  type ParkBuilding,
  type ParkKind,
} from './parks.ts';
import { applyDepartmentFunding } from '../rules/cmd-finance.ts';

const PK = BALANCE.parks;

/** A finished park of `kind` stamped at (x, y), without the command (rules are tested in cmd-civic). */
function park(state: GameState, x: number, y: number, kind: ParkKind = 'park', extra: Partial<Building> = {}): ParkBuilding {
  const { w, h } = placeableSpec(kind);
  const b = stampBuilding(state, { kind, x, y, w, h, ...extra });
  if (!isParkBuilding(b)) throw new Error('not a park');
  return b;
}

/** The highway on row HIGHWAY_ROW: tiles up to 3 rows from it have road access, the rest none. */
function connectedGame(): GameState {
  return blankGame();
}

function fieldAt(state: GameState, x: number, y: number): number {
  return parkField(state)?.[idx(state.world, x, y)] ?? 0;
}

describe('park catalog (P2-02)', () => {
  it('parks and plazas are the parks department: upkeep, no power or water, a reach and a bonus', () => {
    expect(PARK_KINDS).toEqual(kindsOfDepartment('parks'));
    for (const kind of PARK_KINDS) {
      const s = placeableSpec(kind);
      expect(s).toMatchObject({ department: 'parks', expenseLine: 'parks', powerUse: 0, waterUse: 0, capacity: 0 });
      expect(s.needs).toEqual({ road: true, power: false, water: false });
      expect(s.upkeep).toBeGreaterThan(0);
      // The proto-2 reach and bonus the rules read (bridge until P3-08).
      expect(s.reach).toBeGreaterThanOrEqual(1);
      expect(parkBonusOf(kind)).toBeGreaterThan(0);
    }
    // The plaza differs by reach and price, not by a guaranteed upgrade.
    expect(placeableSpec('plaza').reach).toBeGreaterThan(placeableSpec('park').reach);
    expect(placeableSpec('plaza').cost).toBeGreaterThan(placeableSpec('park').cost);
  });
});

describe('park effect: one park', () => {
  it('Chebyshev distance from the nearest footprint tile', () => {
    const plaza = { x: 10, y: 10, w: 2, h: 2 } as const;
    expect(footprintDistance(plaza, 10, 10)).toBe(0);
    expect(footprintDistance(plaza, 11, 11)).toBe(0);
    expect(footprintDistance(plaza, 12, 11)).toBe(1);
    expect(footprintDistance(plaza, 9, 9)).toBe(1);
    expect(footprintDistance(plaza, 14, 7)).toBe(3);
    expect(footprintDistance({ x: 5, y: 5, w: 1, h: 1 }, 1, 6)).toBe(4);
  });

  it('full bonus next to the footprint, falling linearly to 0 just past the radius', () => {
    expect([0, 1, 2, 3, 4, 5, 9].map((d) => parkBonusAt('park', d))).toEqual([8, 8, 6, 4, 2, 0, 0]);
    expect([1, 2, 3, 4, 5, 6, 7].map((d) => parkBonusAt('plaza', d))).toEqual([12, 10, 8, 6, 4, 2, 0]);
    for (const kind of PARK_KINDS) {
      const { reach } = placeableSpec(kind);
      expect(parkBonusAt(kind, reach), kind).toBeGreaterThan(0);
      expect(parkBonusAt(kind, reach + 1), kind).toBe(0);
    }
  });

  it('only a finished park with road access and parks funding works', () => {
    const state = connectedGame();
    const site = park(state, 5, HIGHWAY_ROW + 1, 'park', { state: 'construction', readyAt: 10 });
    const remote = park(state, 20, 20);
    const working = park(state, 7, HIGHWAY_ROW + 2);
    expect(parkStatus(state, site)).toBe('construction');
    expect(parkStatus(state, remote)).toBe('no_road');
    expect(parkStatus(state, working)).toBe('working');
    expect(workingParkIds(state)).toEqual([working.id]);
    applyDepartmentFunding(state, 'parks', 0);
    expect(parkStatus(state, working)).toBe('unfunded');
    expect(parkStatus(state, remote)).toBe('no_road'); // the first reason wins
    expect(workingParkIds(state)).toEqual([]);
    expect(parkField(state)).toBeNull();
  });

  it('the field of a park: by distance, nothing past the radius, nothing without a working park', () => {
    const state = connectedGame();
    expect(parkField(state)).toBeNull();
    const y = HIGHWAY_ROW + 8;
    park(state, 16, y, 'park', { state: 'construction', readyAt: 5 });
    expect(parkField(state)).toBeNull();
    state.buildings[0]!.state = 'active';
    // (16, y) is 8 rows from the highway: no access yet; a road next to it is not needed for the math.
    expect(parkField(state)).toBeNull();
    state.world.access[idx(state.world, 16, y)] = 1;
    expect([16, 17, 18, 19, 20, 21].map((x) => fieldAt(state, x, y))).toEqual([8, 8, 6, 4, 2, 0]);
    expect(fieldAt(state, 12, y - 4)).toBe(2); // diagonal: Chebyshev 4
    expect(fieldAt(state, 11, y)).toBe(0);
    let reached = 0;
    for (const v of parkField(state)!) if (v > 0) reached += 1;
    expect(reached).toBe(9 * 9);
  });

  it('a 2×2 plaza counts once per tile, not once per footprint tile', () => {
    const state = connectedGame();
    const plaza = park(state, 10, HIGHWAY_ROW + 2, 'plaza');
    expect(parkStatus(state, plaza)).toBe('working');
    const effect = parkEffectAt(state, 12, HIGHWAY_ROW + 3);
    expect(effect.contributions).toEqual([{ id: plaza.id, kind: 'plaza', distance: 1, bonus: 12 }]);
    expect(effect.value).toBe(12);
    expect(fieldAt(state, 12, HIGHWAY_ROW + 3)).toBe(12);
    expect(fieldAt(state, 9, HIGHWAY_ROW + 1)).toBe(12);
    expect(fieldAt(state, 17, HIGHWAY_ROW + 2)).toBe(parkBonusOf('plaza') / 6); // d = 6
    expect(fieldAt(state, 18, HIGHWAY_ROW + 2)).toBe(0);
  });

  it('is clipped at the edges of the map', () => {
    const state = blankGame({ highwayRow: 0 });
    const corner = park(state, 0, 1);
    expect(parkStatus(state, corner)).toBe('working');
    const field = parkField(state)!;
    let reached = 0;
    for (const v of field) if (v > 0) reached += 1;
    expect(reached).toBe(5 * 6); // x 0..4, y 0..5
    expect(fieldAt(state, 0, 0)).toBe(8);
    expect(fieldAt(state, 4, 5)).toBe(2);
    expect(fieldAt(state, 5, 1)).toBe(0);
    const right = park(state, 30, 30, 'plaza');
    state.world.access[idx(state.world, 30, 30)] = 1;
    expect(parkStatus(state, right)).toBe('working');
    expect(fieldAt(state, 31, 31)).toBe(12);
    expect(fieldAt(state, 24, 24)).toBe(2);
  });
});

describe('park effect: several parks, funding', () => {
  it('overlapping parks add up but never above the cap', () => {
    const state = connectedGame();
    const y = HIGHWAY_ROW + 2;
    park(state, 10, y);
    park(state, 12, y);
    const effect = parkEffectAt(state, 11, y);
    expect(effect.contributions.map((c) => c.bonus)).toEqual([8, 8]);
    expect(effect.sum).toBe(16);
    expect(effect.value).toBe(PK.cap);
    expect(fieldAt(state, 11, y)).toBe(PK.cap);
    // Further away the two terms are below the cap and simply add.
    expect(fieldAt(state, 11, y + 3)).toBe(4 + 4);
    park(state, 14, y - 1, 'plaza'); // footprint (14..15, y − 1..y)
    expect(parkEffectAt(state, 13, y).sum).toBe(4 + 8 + 12);
    expect(fieldAt(state, 13, y)).toBe(PK.cap);
    expect(Math.max(...parkField(state)!)).toBe(PK.cap);
  });

  it('parks funding scales the capped effect; 0 takes it away', () => {
    const state = connectedGame();
    const y = HIGHWAY_ROW + 2;
    park(state, 10, y);
    park(state, 12, y);
    applyDepartmentFunding(state, 'parks', 50);
    expect(fieldAt(state, 11, y)).toBe(PK.cap / 2);
    expect(fieldAt(state, 9, y)).toBe(6); // one park at d = 1 (8), the other at d = 3 (4): 12 / 2
    expect(parkEffectAt(state, 9, y).value).toBe(fieldAt(state, 9, y));
    applyDepartmentFunding(state, 'parks', 0);
    expect(parkField(state)).toBeNull();
    expect(parkEffectAt(state, 11, y)).toEqual({ contributions: [], sum: 0, value: 0 });
  });

  it('shares by zone: R full, C three quarters, industry none', () => {
    expect([parkShare('R'), parkShare('C'), parkShare('I')]).toEqual([PK.zoneShare.R, PK.zoneShare.C, 0]);
    expect(parkShare('R')).toBe(1);
  });

  it('the field never touches the RNG or the state', () => {
    const state = connectedGame();
    park(state, 10, HIGHWAY_ROW + 2, 'plaza');
    const rng = [...state.rng];
    const desirability = state.world.desirability.slice();
    parkField(state);
    parkEffectAt(state, 3, 3);
    expect(state.rng).toEqual(rng);
    expect(state.world.desirability).toEqual(desirability);
  });
});
