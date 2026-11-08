import { describe, expect, it } from 'vitest';
import {
  addBuilding,
  footprintTiles,
  getBuilding,
  getBuildingAt,
  rebuildBuildingIndex,
  removeBuilding,
  type BuildingStore,
  type NewBuilding,
} from './buildings.ts';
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
    level: 1,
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
