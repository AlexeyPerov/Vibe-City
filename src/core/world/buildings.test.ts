import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { PLACEABLE_KINDS, placeableSpec } from '../config/civic.ts';
import {
  addBuilding,
  footprintTiles,
  getBuilding,
  getBuildingAt,
  neutralBuildingFields,
  defaultDeveloperOf,
  buildingFieldsIssue,
  rebuildBuildingIndex,
  removeBuilding,
  type Building,
  type BuildingStore,
  type NewBuilding,
} from './buildings.ts';
import { capacityOf } from '../sim/stages.ts';
import { MAX_STORED_MASS } from './waste-store.ts';
import { createWorld, idx } from './world.ts';

function store(size = 8): BuildingStore {
  return { world: createWorld(size, size), buildings: [], buildingIndex: new Map(), nextBuildingId: 1 };
}

function spec(x: number, y: number, size: 1 | 2 = 1): NewBuilding {
  return {
    kind: 'R',
    x,
    y,
    w: size,
    h: size,
    stage: 1,
    variant: 0,
    state: 'active',
    readyAt: 0,
    bornAt: 0,
    troubleMonths: 0,
  };
}

describe('buildings', () => {
  it('lists footprint tiles row by row', () => {
    const { world } = store();
    expect(footprintTiles(world, { x: 2, y: 3, w: 2, h: 2 })).toEqual([
      idx(world, 2, 3),
      idx(world, 3, 3),
      idx(world, 2, 4),
      idx(world, 3, 4),
    ]);
  });

  it('assigns monotonic ids and stamps every footprint tile', () => {
    const s = store();
    const small = addBuilding(s, spec(0, 0));
    const big = addBuilding(s, spec(4, 4, 2));
    expect([small.id, big.id]).toEqual([1, 2]);
    expect(s.nextBuildingId).toBe(3);
    for (const i of footprintTiles(s.world, big)) expect(s.world.building[i]).toBe(2);
    expect(getBuildingAt(s, 5, 5)).toBe(big);
    expect(getBuildingAt(s, 1, 1)).toBeUndefined();
    expect(getBuildingAt(s, -1, 0)).toBeUndefined();
    expect(getBuilding(s, 1)).toBe(small);
  });

  it('refuses footprints that leave the map or overlap', () => {
    const s = store();
    addBuilding(s, spec(4, 4, 2));
    expect(() => addBuilding(s, spec(7, 7, 2))).toThrow(RangeError);
    expect(() => addBuilding(s, spec(5, 5))).toThrow(/already belongs/);
    expect(s.buildings).toHaveLength(1);
  });

  it('removes a building, clears its tiles and never reuses the id', () => {
    const s = store();
    const a = addBuilding(s, spec(0, 0, 2));
    const b = addBuilding(s, spec(4, 0));
    expect(removeBuilding(s, a.id)).toBe(a);
    for (const i of footprintTiles(s.world, a)) expect(s.world.building[i]).toBe(0);
    expect(s.buildings).toEqual([b]);
    expect(removeBuilding(s, a.id)).toBeUndefined();
    expect(addBuilding(s, spec(0, 0)).id).toBe(3);
  });

  it('rebuilds the id index from the ordered list', () => {
    const s = store();
    const a = addBuilding(s, spec(0, 0));
    s.buildingIndex = new Map();
    rebuildBuildingIndex(s);
    expect(getBuildingAt(s, 0, 0)).toBe(a);
  });
});

describe('stage keys and defaulted fields (P2-00, P3-00)', () => {
  it('only R/C/I have a stage: a 2×2 R holds its stage a tile × 4, a 2×2 school or a 4×4 power plant holds nobody', () => {
    // P5-02: the `big` row of a merged 2×2 is gone — capacity is the stage's figure a tile × the lot (AP-47).
    expect(capacityOf({ kind: 'R', w: 2, h: 2, stage: 3 })).toBe(BALANCE.zoneStages.perTile.R[2] * 4);
    expect(capacityOf({ kind: 'I', w: 1, h: 1, stage: 2 })).toBe(BALANCE.zoneStages.perTile.I[1]);
    for (const kind of PLACEABLE_KINDS) {
      const { w, h } = placeableSpec(kind);
      expect(capacityOf({ kind, w, h, stage: 1 }), kind).toBe(0);
      expect(capacityOf({ kind, w: 2, h: 2, stage: 1 }), kind).toBe(0);
    }
  });

  it('new records get neutral defaulted fields unless the spec gives them', () => {
    const s = store();
    const plain = addBuilding(s, spec(0, 0));
    expect(plain).toMatchObject({ education: 40, health: 50, waste: 0, wasteRemainder: 0, abandonCause: 'none' });
    const ruin = addBuilding(s, { ...spec(2, 0), state: 'abandoned' });
    expect(ruin.abandonCause).toBe('decline');
    const given = addBuilding(s, { ...spec(4, 0), waste: 12, health: 80, funding: 120, fleetFunding: 0 });
    expect([given.waste, given.health, given.funding, given.fleetFunding]).toEqual([12, 80, 120, 0]);
    expect(plain).toMatchObject({ funding: BALANCE.buildingFunding.default, fleetFunding: BALANCE.buildingFunding.default, output: 0 });
    expect(neutralBuildingFields('active')).toEqual({
      education: BALANCE.social.neutral.education,
      health: BALANCE.social.neutral.health,
      waste: 0,
      wasteRemainder: 0,
      declined: 0,
      abandonCause: 'none',
      funding: BALANCE.buildingFunding.default,
      fleetFunding: BALANCE.buildingFunding.default,
      output: 0,
      wear: 0,
      facing: 0,
    });
    for (const b of s.buildings) expect(buildingFieldsIssue(b)).toBeNull();
    // Proto-5 (P5-00): R/C/I take their zone's bridge type unless the spec names one (DECISIONS P5-D17); others none.
    expect(plain.developer).toBe(defaultDeveloperOf(plain.kind));
    const more = store();
    expect(addBuilding(more, { ...spec(0, 0), kind: 'C' }).developer).toBe('Cs2');
    expect(addBuilding(more, { ...spec(1, 0), kind: 'I' }).developer).toBe('IM');
    expect(addBuilding(more, { ...spec(2, 0), developer: 'R3' }).developer).toBe('R3');
    expect(defaultDeveloperOf('park')).toBe('none');
  });

  it('buildingFieldsIssue rejects values out of bounds and causes that disagree with the state', () => {
    const ok = { ...neutralBuildingFields('active'), state: 'active' } as Building;
    const cases: [Partial<Building>, RegExp][] = [
      [{ education: 101 }, /education/],
      [{ health: -1 }, /health/],
      [{ health: 50.5 }, /health/],
      [{ waste: MAX_STORED_MASS + 1 }, /waste:/],
      [{ waste: Number.NaN }, /waste:/],
      [{ wasteRemainder: BALANCE.waste.fixedPoint }, /wasteRemainder/],
      [{ abandonCause: 'flood' as never }, /unknown cause/],
      [{ abandonCause: 'fire' }, /does not match state active/],
      [{ state: 'abandoned' }, /none does not match state abandoned/],
      [{ funding: 7 }, /funding:/],
      [{ funding: BALANCE.buildingFunding.max + BALANCE.buildingFunding.step }, /funding:/],
      [{ funding: -5 }, /funding:/],
      [{ fleetFunding: 2.5 }, /fleetFunding:/],
      [{ fleetFunding: '100' as never }, /fleetFunding:/],
      [{ output: -1 }, /output:/],
      [{ output: 1.5 }, /output:/],
    ];
    for (const [change, message] of cases) expect(buildingFieldsIssue({ ...ok, ...change }), JSON.stringify(change)).toMatch(message);
    expect(buildingFieldsIssue({ ...ok, state: 'abandoned', abandonCause: 'fire' })).toBeNull();
    expect(buildingFieldsIssue({ ...ok, waste: MAX_STORED_MASS })).toBeNull();
    const { min, max } = BALANCE.buildingFunding;
    expect(buildingFieldsIssue({ ...ok, funding: min, fleetFunding: max, output: 5000 })).toBeNull();
  });
});
