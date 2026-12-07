import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { kindsOfDepartment, placeableSpec } from '../config/civic.ts';
import { applyDepartmentFunding } from '../rules/cmd-finance.ts';
import { blankGame, HIGHWAY_ROW, stampBuilding } from '../rules/test-helpers.ts';
import type { GameState } from '../state.ts';
import type { Building } from '../world/buildings.ts';
import { idx } from '../world/world.ts';
import { edgeDistance } from './edge-field.ts';
import {
  isNeglectedFunding,
  isParkBuilding,
  parkCap,
  parkEffectAt,
  parkEffectOf,
  parkEffectsAt,
  parkFields,
  parksNeglected,
  parkStatus,
  parkTerm,
  PARK_KINDS,
  workingParkIds,
  type ParkBuilding,
  type ParkKind,
} from './parks.ts';

const PK = BALANCE.parks;

/** A finished park of `kind` stamped at (x, y), without the command (rules are tested in cmd-civic). */
function park(state: GameState, x: number, y: number, kind: ParkKind = 'park', extra: Partial<Building> = {}): ParkBuilding {
  const { w, h } = placeableSpec(kind);
  const b = stampBuilding(state, { kind, x, y, w, h, ...extra });
  if (!isParkBuilding(b)) throw new Error('not a park');
  return b;
}

/** The term of tile (x, y) for a lot of `zone` from the moment's park fields. */
function fieldAt(state: GameState, zone: 'R' | 'C', x: number, y: number): number {
  return parkFields(state)?.[zone][idx(state.world, x, y)] ?? 0;
}

describe('park catalog (GAME_DESIGN proto-3 §2, §9)', () => {
  it('nine kinds of the parks department: SC4 Res and Com effects, no power, a road; the radius is the larger effect', () => {
    expect(PARK_KINDS).toEqual(kindsOfDepartment('parks'));
    expect(PARK_KINDS).toHaveLength(9); // proto-5 added the beach (P5-01)
    for (const kind of PARK_KINDS) {
      const s = placeableSpec(kind);
      expect(s).toMatchObject({ department: 'parks', expenseLine: 'parks', powerUse: 0, capacity: 0 });
      expect(s.needs).toEqual({ road: true, power: false, water: false });
      expect(s.upkeep).toBeGreaterThan(0);
      expect(s.radius, kind).toBe(Math.max(s.parkEffect!.res.radius, s.parkEffect!.com.radius));
      expect(parkEffectOf(kind, 'R')).toEqual(s.parkEffect!.res);
      expect(parkEffectOf(kind, 'C')).toEqual(s.parkEffect!.com);
      expect(parkEffectOf(kind, 'I')).toEqual({ strength: 0, radius: 0 });
    }
    // BALANCE §24 P, a few rows: Small Park Green Res 50 / 15, Com 30 / 15; Large Park Green Res 75 / 45.
    expect(placeableSpec('park').parkEffect).toEqual({ res: { strength: 50, radius: 15 }, com: { strength: 30, radius: 15 } });
    expect(placeableSpec('large_park').parkEffect!.res).toEqual({ strength: 75, radius: 45 });
    expect(placeableSpec('playground').parkEffect!.com).toEqual({ strength: 0, radius: 0 });
    expect([parkCap('R'), parkCap('C'), parkCap('I')]).toEqual([24, 20, 0]);
  });
});

describe('park effect: one park', () => {
  it('Euclidean distance between tile centres from the nearest footprint tile', () => {
    const plaza = { x: 10, y: 10, w: 2, h: 2 } as const;
    expect(edgeDistance(plaza, 10, 10)).toBe(0);
    expect(edgeDistance(plaza, 11, 11)).toBe(0);
    expect(edgeDistance(plaza, 12, 11)).toBe(1);
    expect(edgeDistance(plaza, 9, 9)).toBeCloseTo(Math.SQRT2);
    expect(edgeDistance(plaza, 14, 7)).toBeCloseTo(Math.hypot(3, 3));
    expect(edgeDistance({ x: 5, y: 5, w: 1, h: 1 }, 1, 5)).toBe(4);
  });

  it('full strength on the footprint, falling linearly from its edge to 0 at the radius', () => {
    const expected = [50, 50 * (14 / 15), 50 * (10 / 15), 50 * (5 / 15), 50 / 15, 0, 0];
    [0, 1, 5, 10, 14, 15, 20].forEach((d, k) => expect(parkEffectAt('park', 'R', d), `d ${d}`).toBeCloseTo(expected[k]!));
    expect(parkEffectAt('park', 'C', 3)).toBeCloseTo(30 * (12 / 15));
    expect(parkEffectAt('park', 'I', 0)).toBe(0);
    for (const kind of PARK_KINDS) {
      for (const zone of ['R', 'C'] as const) {
        const { strength, radius } = parkEffectOf(kind, zone);
        if (strength === 0) continue;
        expect(parkEffectAt(kind, zone, radius - 1), `${kind} ${zone}`).toBeGreaterThan(0);
        expect(parkEffectAt(kind, zone, radius), `${kind} ${zone}`).toBe(0);
      }
    }
  });

  it('only a finished park with road access and parks funding works', () => {
    const state = blankGame();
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
    expect(parkFields(state)).toBeNull();
  });

  it('the fields of a park: Res on R, Com on C, by distance from the edge, capped', () => {
    const state = blankGame();
    expect(parkFields(state)).toBeNull();
    const y = HIGHWAY_ROW + 2;
    park(state, 4, y, 'lawn'); // Res 30 / 15, Com 20 / 10
    // R: 30 on the footprint is above the cap of 24; at 9 tiles 30 · 6 / 15 = 12.
    expect(fieldAt(state, 'R', 4, y)).toBe(24);
    expect(fieldAt(state, 'R', 13, y)).toBeCloseTo(12);
    expect(fieldAt(state, 'R', 19, y)).toBe(0);
    // C: 20 on the footprint, at 5 tiles 10, nothing from 10 tiles.
    expect(parkFields(state)!.C[idx(state.world, 4, y)]).toBe(20);
    expect(parkFields(state)!.C[idx(state.world, 9, y)]).toBeCloseTo(10);
    expect(parkFields(state)!.C[idx(state.world, 14, y)]).toBe(0);
  });

  it('is clipped at the edges of the map', () => {
    const state = blankGame({ highwayRow: 0 });
    const corner = park(state, 0, 1, 'playground'); // Res 60 / 15
    expect(parkStatus(state, corner)).toBe('working');
    const field = parkFields(state)!.R;
    let reached = 0;
    for (const v of field) if (v > 0) reached += 1;
    // Tiles of the 32×32 map within 15 (exclusive) of (0, 1).
    let expected = 0;
    for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) if (Math.hypot(x, y - 1) < 15) expected += 1;
    expect(reached).toBe(expected);
  });
});

describe('park effect: several parks, funding', () => {
  it('overlapping parks add up but never above the cap of their zone (R 24, C 20)', () => {
    const state = blankGame();
    const y = HIGHWAY_ROW + 2;
    park(state, 4, y, 'square'); // Res 25 / 15, Com 50 / 15
    park(state, 6, y, 'square');
    const effect = parkEffectsAt(state, 10, y);
    const parts = effect.contributions.map((c) => [c.R, c.C]);
    const expected = [
      [25 * (9 / 15), 50 * (9 / 15)],
      [25 * (11 / 15), 50 * (11 / 15)],
    ];
    expect(parts).toHaveLength(2);
    parts.flat().forEach((v, k) => expect(v).toBeCloseTo(expected.flat()[k]!));
    expect(effect.sum.R).toBeCloseTo(25 * (20 / 15));
    expect(effect.value).toEqual({ R: 24, C: 20 });
    // Far enough away the two terms are below the caps and simply add.
    const far = parkEffectsAt(state, 17, y);
    expect(far.value.R).toBeCloseTo(25 * (2 / 15) + 25 * (4 / 15));
    let top = 0;
    let topC = 0;
    for (let x = 0; x < 32; x++) {
      for (let yy = 0; yy < 32; yy++) {
        top = Math.max(top, fieldAt(state, 'R', x, yy));
        topC = Math.max(topC, fieldAt(state, 'C', x, yy));
      }
    }
    expect(top).toBe(PK.cap.R);
    expect(topC).toBe(PK.cap.C);
  });

  it('parks funding scales the capped effect; 0 takes it away', () => {
    const state = blankGame();
    const y = HIGHWAY_ROW + 2;
    park(state, 10, y, 'large_park');
    expect(fieldAt(state, 'R', 20, y)).toBe(24);
    applyDepartmentFunding(state, 'parks', 50);
    expect(fieldAt(state, 'R', 20, y)).toBe(12);
    expect(parkEffectsAt(state, 20, y).value.R).toBe(12);
    expect(parkTerm(100, 50, 'C')).toBe(10);
    applyDepartmentFunding(state, 'parks', 0);
    expect(parkFields(state)).toBeNull();
    expect(parkEffectsAt(state, 11, y)).toEqual({ contributions: [], sum: { R: 0, C: 0 }, value: { R: 0, C: 0 } });
  });

  it('parks look neglected below 60 % funding (BALANCE §24 P)', () => {
    const state = blankGame();
    expect(parksNeglected(state)).toBe(false);
    applyDepartmentFunding(state, 'parks', 60);
    expect(parksNeglected(state)).toBe(false);
    applyDepartmentFunding(state, 'parks', 55);
    expect(parksNeglected(state)).toBe(true);
    expect([isNeglectedFunding(0), isNeglectedFunding(59), isNeglectedFunding(60), isNeglectedFunding(100)]).toEqual([true, true, false, false]);
  });

  it('the fields never touch the RNG or the state; they are kept until the parks or funding change', () => {
    const state = blankGame();
    park(state, 10, HIGHWAY_ROW + 2, 'plaza');
    const rng = [...state.rng];
    const desirability = state.world.desirability.slice();
    const first = parkFields(state);
    expect(parkFields(state)).toBe(first);
    parkEffectsAt(state, 3, 3);
    expect(state.rng).toEqual(rng);
    expect(state.world.desirability).toEqual(desirability);
    applyDepartmentFunding(state, 'parks', 80);
    expect(parkFields(state)).not.toBe(first);
  });
});
