import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { DEFAULT_POWER_KIND, DEFAULT_WATER_KIND, placeableSpec } from '../config/civic.ts';
import { hashState } from '../hash.ts';
import type { GameState } from '../state.ts';
import { CIVIC_KINDS, DensityCode, RoadType, UTILITY_KINDS, ZoneType, type UtilityKind } from '../types.ts';
import type { Building, NewBuilding } from '../world/buildings.ts';
import { streetWasteAt } from '../world/waste-store.ts';
import { idx } from '../world/world.ts';
import { capacityOf } from '../sim/stages.ts';
import { demolitionCost } from './cmd-bulldoze.ts';
import { placementClearance } from './cmd-place.ts';
import { PLANNED_PLACEMENTS, type Command } from './commands.ts';
import { blankGame, changedTiles, HIGHWAY_ROW, run, snapshotBase, stampBuilding, stampPlaceable, shoreFor } from './test-helpers.ts';
import { validateCommand } from './validate.ts';

const PLANT = placeableSpec(DEFAULT_POWER_KIND);
const PUMP = placeableSpec(DEFAULT_WATER_KIND);

const place = (kind: UtilityKind, x: number, y: number): Command => ({ type: 'placeBuilding', kind, x, y });

/** Tiles of the `w × h` rectangle at (x, y), row by row (the order of a footprint). */
function rectTiles(state: GameState, x: number, y: number, w: number, h: number): number[] {
  const tiles: number[] = [];
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) tiles.push(idx(state.world, xx, yy));
  return tiles;
}

describe('placeBuilding', () => {
  it('puts an active plant on free grass, clears zones and trees, charges its cost', () => {
    const state = blankGame();
    const { world } = state;
    expect(PLANT).toMatchObject({ kind: 'coal_plant', w: 4, h: 4 });
    expect(run(state, { type: 'zone', rect: { x: 10, y: 10, w: 2, h: 1 }, zone: 'R' }).result.ok).toBe(true);
    world.tree[idx(world, 11, 11)] = 3;
    const before = snapshotBase(state);
    const funds = state.economy.funds;

    const preview = validateCommand(state, place('coal_plant', 10, 10));
    const { result, ctx, spent } = run(state, place('coal_plant', 10, 10));

    const footprint = rectTiles(state, 10, 10, PLANT.w, PLANT.h);
    expect(result).toEqual({ ok: true, cost: PLANT.cost, affected: footprint, issues: [] });
    expect(preview).toEqual(result);
    expect(spent).toBe(PLANT.cost);
    expect(state.economy.funds).toBe(funds - PLANT.cost);
    expect(changedTiles(before, state)).toEqual(footprint);

    const building = state.buildings.at(-1)!;
    expect(building).toMatchObject({ kind: 'coal_plant', x: 10, y: 10, w: 4, h: 4, stage: 1, state: 'active' });
    expect(building.readyAt).toBe(state.tick);
    expect(building.bornAt).toBe(state.tick);
    for (const i of footprint) {
      expect(world.building[i]).toBe(building.id);
      expect(world.zone[i]).toBe(ZoneType.None);
      expect(world.tree[i]).toBe(0);
    }

    expect(ctx.changes.buildingsAdded).toEqual([building.id]);
    expect([...ctx.changes.dirty.tiles.buildings].sort((a, b) => a - b)).toEqual(footprint);
    expect([...ctx.changes.dirty.tiles.ground].sort((a, b) => a - b)).toEqual([idx(world, 10, 10), idx(world, 11, 10)]);
    expect([...ctx.changes.dirty.tiles.decor]).toEqual([idx(world, 11, 11)]);
  });

  it('a water pump is 1×1 and costs its own price; the corner tile of the map is fine', () => {
    const state = blankGame();
    const { result, spent } = run(state, place('water_pump', 31, 31));
    expect(result.ok).toBe(true);
    expect(result.affected).toEqual([idx(state.world, 31, 31)]);
    expect(spent).toBe(PUMP.cost);
    expect(state.buildings.at(-1)).toMatchObject({ kind: 'water_pump', w: 1, h: 1, state: 'active' });
  });

  it('every utility kind is placed with its catalog footprint and price', () => {
    for (const kind of UTILITY_KINDS) {
      const state = blankGame({ funds: 100_000 });
      const spec = placeableSpec(kind);
      const { result, spent } = run(state, place(kind, 10, 10));
      expect(result, kind).toEqual({ ok: true, cost: spec.cost, affected: rectTiles(state, 10, 10, spec.w, spec.h), issues: [] });
      expect(spent, kind).toBe(spec.cost);
      expect(state.buildings.at(-1), kind).toMatchObject({ kind, w: spec.w, h: spec.h, state: 'active' });
    }
  });

  it('roads, the highway and placed buildings under the footprint are occupied, houses in the way: nothing is placed', () => {
    const state = blankGame();
    const { world } = state;
    expect(run(state, { type: 'buildRoad', path: [{ x: 5, y: 5 }, { x: 5, y: 6 }] }).result.ok).toBe(true);
    const house = stampBuilding(state, { x: 20, y: 20 });
    const pump = stampPlaceable(state, 'water_pump', 25, 20);
    const funds = state.economy.funds;
    const before = snapshotBase(state);

    const onRoad = run(state, place('coal_plant', 4, 5));
    expect(onRoad.result).toEqual({
      ok: false,
      cost: 0,
      affected: [],
      issues: [{ code: 'occupied', tiles: [idx(world, 5, 5), idx(world, 5, 6)] }],
    });
    expect(run(state, place('water_pump', 7, HIGHWAY_ROW)).result.issues).toEqual([
      { code: 'occupied', tiles: [idx(world, 7, HIGHWAY_ROW)] },
    ]);
    expect(run(state, place('coal_plant', 24, 19)).result.issues).toEqual([
      { code: 'occupied', tiles: [idx(world, pump.x, pump.y)] },
    ]);
    // A house is replaced only on request (P2-D53).
    expect(run(state, place('coal_plant', 19, 19)).result.issues).toEqual([
      { code: 'buildings_in_way', tiles: [idx(world, house.x, house.y)] },
    ]);
    expect(state.economy.funds).toBe(funds);
    expect(changedTiles(before, state)).toEqual([]);
    expect(world.road[idx(world, 5, 5)]).toBe(RoadType.Road);
  });

  it('a footprint leaving the map is out_of_bounds', () => {
    const state = blankGame();
    // The 4×4 plant fits at (28, 28) and no further.
    expect(validateCommand(state, place('coal_plant', 28, 28)).ok).toBe(true);
    for (const [x, y] of [[29, 10], [10, 29], [31, 10], [10, 31], [-1, 10], [10, -1], [40, 40]] as const) {
      expect(validateCommand(state, place('coal_plant', x, y)), `${x},${y}`).toMatchObject({
        ok: false,
        affected: [],
        issues: [{ code: 'out_of_bounds' }],
      });
    }
    expect(validateCommand(state, place('water_pump', 32, 0)).issues[0]?.code).toBe('out_of_bounds');
  });

  it('is rejected whole without enough money, and while funds are negative (D-20)', () => {
    const short = blankGame({ funds: PLANT.cost - 1 });
    const { result, spent } = run(short, place('coal_plant', 10, 10));
    expect(result.ok).toBe(false);
    expect(result.issues.map((i) => i.code)).toEqual(['insufficient_funds']);
    expect(spent).toBe(0);
    expect(short.buildings).toEqual([]);

    expect(run(blankGame({ funds: PLANT.cost }), place('coal_plant', 10, 10)).result.ok).toBe(true);
    expect(run(blankGame({ funds: -1 }), place('water_pump', 10, 10)).result.issues.map((i) => i.code)).toEqual([
      'insufficient_funds',
    ]);
  });

  it('rejects malformed commands from the debug console', () => {
    const state = blankGame();
    const bad = [
      { type: 'placeBuilding', kind: 'stadium', x: 1, y: 1 },
      { type: 'placeBuilding', kind: 'R', x: 1, y: 1 },
      // Proto-2 kinds are gone with the proto-3 catalog.
      { type: 'placeBuilding', kind: 'power_plant', x: 1, y: 1 },
      { type: 'placeBuilding', kind: 'school', x: 1, y: 1 },
      { type: 'placeBuilding', kind: 'water_pump', x: 1.5, y: 1 },
      { type: 'placeBuilding', kind: 'water_pump', x: 1 },
    ] as unknown as Command[];
    for (const cmd of bad) {
      expect(validateCommand(state, cmd)).toMatchObject({ ok: false, issues: [{ code: 'invalid_value' }] });
    }
  });

  it('every civic kind is placeable: no planned placement is left (P2-02, P2-04, P2-05)', () => {
    const state = blankGame({ funds: 100_000 });
    expect(Object.keys(PLANNED_PLACEMENTS)).toEqual([]);
    for (const kind of CIVIC_KINDS) {
      shoreFor(state, kind, 10, 10);
      const result = validateCommand(state, { type: 'placeBuilding', kind, x: 10, y: 10 });
      expect(result.ok, kind).toBe(true);
    }
  });

  it('bulldozing a utility costs its catalog demolition price and removes it whole', () => {
    const state = blankGame();
    run(state, place('coal_plant', 10, 10));
    run(state, place('water_pump', 14, 10));
    const plant = state.buildings[0]!;

    const { result, spent, ctx } = run(state, { type: 'bulldoze', rect: { x: 11, y: 11, w: 1, h: 1 } });
    expect(result.ok).toBe(true);
    expect(spent).toBe(PLANT.demolishCost);
    // SC4 Bulldoze Cost of the coal plant, no longer 20 % of its price.
    expect(spent).toBe(BALANCE.catalog.power.coal_plant.demolish);
    expect(ctx.changes.buildingsRemoved).toEqual([plant.id]);
    expect(state.world.building[idx(state.world, 10, 10)]).toBe(0);

    expect(run(state, { type: 'bulldoze', rect: { x: 14, y: 10, w: 1, h: 1 } }).spent).toBe(PUMP.demolishCost);
    expect(state.buildings).toEqual([]);
  });

  it('draws the appearance variant from the simulation RNG; validation leaves the RNG alone', () => {
    const a = blankGame();
    const b = blankGame();
    const rng = [...a.rng];
    validateCommand(a, place('coal_plant', 10, 10));
    expect(a.rng).toEqual(rng);
    run(a, place('coal_plant', 10, 10));
    run(b, place('coal_plant', 10, 10));
    expect(a.rng).not.toEqual(rng);
    expect(a.buildings[0]?.variant).toBe(b.buildings[0]?.variant);
  });

  it('power and water follow at once: a plant next to a connected road powers the zones around it', () => {
    const state = blankGame();
    const { world } = state;
    // A road down column 5 from the highway; the 4×4 plant beside it (6..9 × 5..8), homes below it.
    const path = [5, 6, 7, 8, 9, 10, 11, 12].map((y) => ({ x: 5, y }));
    run(state, { type: 'buildRoad', path });
    run(state, { type: 'zone', rect: { x: 6, y: 10, w: 2, h: 2 }, zone: 'R' });
    expect(world.power[idx(world, 6, 10)]).toBe(0);

    const { ctx } = run(state, place('coal_plant', 6, 5));
    expect(world.power[idx(world, 6, 10)]).toBe(1);
    expect(world.power[idx(world, 7, 11)]).toBe(1);
    expect(ctx.changes.dirty.tiles.overlays.has(idx(world, 6, 10))).toBe(true);
    expect(state.stats.powerSupply).toBe(PLANT.capacity);
  });
});

describe('placeBuilding over zoned lots and buildings (P2-D53)', () => {
  // A 2×2 civic building that starts as a site: the clinic (the proto-2 tests used the 2×2 fire station,
  // 1×2 since proto-3). The rule is the same for every placeable kind.
  const SITE = placeableSpec('clinic');
  const clinic = (x: number, y: number, replace?: boolean): Command =>
    replace === undefined ? { type: 'placeBuilding', kind: 'clinic', x, y } : { type: 'placeBuilding', kind: 'clinic', x, y, replace };

  /** A zoned lot with a house on it (zone first, as growth builds it). */
  function house(state: GameState, x: number, y: number, spec: Partial<NewBuilding> = {}): Building {
    const zone = (spec.kind ?? 'R') as 'R' | 'C' | 'I';
    const w = spec.w ?? 1;
    expect(run(state, { type: 'zone', rect: { x, y, w, h: w }, zone, density: 'high' }).result.ok).toBe(true);
    return stampBuilding(state, { x, y, ...spec, h: w });
  }

  it('empty zoned lots of any zone and density and trees go with the placement, for its price alone', () => {
    const state = blankGame();
    const { world } = state;
    run(state, { type: 'zone', rect: { x: 10, y: 10, w: 1, h: 1 }, zone: 'R', density: 'medium' });
    run(state, { type: 'zone', rect: { x: 11, y: 10, w: 1, h: 1 }, zone: 'C', density: 'high' });
    run(state, { type: 'zone', rect: { x: 10, y: 11, w: 1, h: 1 }, zone: 'I' });
    world.tree[idx(world, 11, 11)] = 2;
    const before = snapshotBase(state);
    const funds = state.economy.funds;

    const footprint = [idx(world, 10, 10), idx(world, 11, 10), idx(world, 10, 11), idx(world, 11, 11)];
    expect(placementClearance(state, footprint)).toMatchObject({ lots: 3, landfill: 0, trees: 1, buildings: [], demolition: 0 });
    const preview = validateCommand(state, clinic(10, 10));
    const { result, spent, ctx } = run(state, clinic(10, 10));
    expect(result).toEqual({ ok: true, cost: SITE.cost, affected: footprint, issues: [] });
    expect(preview).toEqual(result);
    expect(spent).toBe(SITE.cost);
    expect(state.economy.funds).toBe(funds - SITE.cost);
    expect(changedTiles(before, state)).toEqual(footprint);
    for (const i of footprint) {
      expect(world.zone[i]).toBe(ZoneType.None);
      expect(world.density[i]).toBe(DensityCode.none);
      expect(world.tree[i]).toBe(0);
    }
    expect(state.buildings.at(-1)).toMatchObject({ kind: 'clinic', x: 10, y: 10, state: 'construction' });
    expect([...ctx.changes.dirty.tiles.ground].sort((a, b) => a - b)).toEqual(footprint.slice(0, 3));
    // Shift over free land is the same placement: nothing in the way, nothing extra.
    const other = blankGame();
    expect(validateCommand(other, clinic(10, 10, true))).toEqual(validateCommand(other, clinic(10, 10)));
  });

  it('R/C/I buildings in the way: refused without replace; with it they go as the bulldozer takes them, at its price on top', () => {
    const state = blankGame();
    const { world } = state;
    const home = house(state, 10, 10, { stage: 2 });
    home.waste = 7;
    const shop = house(state, 11, 10, { kind: 'C', stage: 1 });
    const ruin = house(state, 10, 11, { state: 'abandoned', abandonCause: 'fire' });
    const site = house(state, 11, 11, { state: 'construction' });
    const before = snapshotBase(state);
    const funds = state.economy.funds;
    const footprint = [idx(world, 10, 10), idx(world, 11, 10), idx(world, 10, 11), idx(world, 11, 11)];
    const demolition = demolitionCost(home) + demolitionCost(shop) + demolitionCost(ruin) + demolitionCost(site);
    expect(demolition).toBe(20 + 10 + 5 + 10);

    expect(run(state, clinic(10, 10)).result).toEqual({
      ok: false,
      cost: 0,
      affected: [],
      issues: [{ code: 'buildings_in_way', tiles: footprint }],
    });
    expect(run(state, clinic(10, 10, false)).result.issues.map((i) => i.code)).toEqual(['buildings_in_way']);
    expect(changedTiles(before, state)).toEqual([]);

    const c = placementClearance(state, footprint);
    expect(c).toMatchObject({ buildings: [home.id, shop.id, ruin.id, site.id], demolished: footprint.slice().sort((a, b) => a - b), demolition });
    // Finished ones only: the stage-2 home and the shop; the ruin and the site house nobody.
    expect(c.residents).toBe(capacityOf(home));
    expect(c.jobs).toBe(capacityOf(shop));

    const preview = validateCommand(state, clinic(10, 10, true));
    const { result, spent, ctx } = run(state, clinic(10, 10, true));
    expect(result).toEqual({ ok: true, cost: SITE.cost + demolition, affected: footprint, issues: [] });
    expect(preview).toEqual(result);
    expect(spent).toBe(SITE.cost + demolition);
    expect(state.economy.funds).toBe(funds - SITE.cost - demolition);
    expect(state.economy.ledger.capitalOutflows).toBeGreaterThanOrEqual(SITE.cost + demolition);
    expect(ctx.changes.buildingsRemoved).toEqual([home.id, shop.id, ruin.id, site.id]);
    for (const id of [home.id, shop.id, ruin.id, site.id]) expect(state.buildingIndex.has(id)).toBe(false);
    const station = state.buildings.at(-1)!;
    expect(station).toMatchObject({ kind: 'clinic', x: 10, y: 10, w: SITE.w, h: SITE.h });
    for (const i of footprint) {
      expect(world.building[i]).toBe(station.id);
      expect(world.zone[i]).toBe(ZoneType.None);
    }
    // The home's street backlog is a pile on its anchor tile, as after the bulldozer (no mass lost).
    expect(streetWasteAt(state.waste, idx(world, 10, 10))).toBe(7);
  });

  it('a 2×2 only partly under the footprint goes whole; its tiles outside keep their zone and are listed as changed', () => {
    const state = blankGame();
    const { world } = state;
    const big = house(state, 11, 10, { w: 2, stage: 3 });
    const before = snapshotBase(state);
    const footprint = [idx(world, 10, 10), idx(world, 11, 10), idx(world, 10, 11), idx(world, 11, 11)];
    const outside = [idx(world, 12, 10), idx(world, 12, 11)];

    expect(run(state, clinic(10, 10)).result.issues).toEqual([{ code: 'buildings_in_way', tiles: [idx(world, 11, 10), idx(world, 11, 11)] }]);
    expect(placementClearance(state, footprint).demolished).toEqual([idx(world, 11, 10), idx(world, 12, 10), idx(world, 11, 11), idx(world, 12, 11)]);
    const { result, spent } = run(state, clinic(10, 10, true));
    expect(result).toEqual({ ok: true, cost: SITE.cost + demolitionCost(big), affected: [...footprint, ...outside], issues: [] });
    expect(spent).toBe(SITE.cost + 10 * 3 * 4);
    expect(state.buildingIndex.has(big.id)).toBe(false);
    expect(changedTiles(before, state)).toEqual([...footprint, ...outside].sort((a, b) => a - b));
    for (const i of outside) {
      expect(world.building[i]).toBe(0);
      expect(world.zone[i]).toBe(ZoneType.R);
    }
  });

  it('nothing clears roads, placed buildings or a landfill holding waste: then houses in the way are occupied too, Shift or not', () => {
    const state = blankGame();
    const { world } = state;
    run(state, { type: 'buildRoad', path: [{ x: 10, y: 10 }] });
    house(state, 11, 10);
    stampBuilding(state, { kind: 'park', x: 20, y: 10 });
    house(state, 21, 10);
    run(state, { type: 'zoneLandfill', rect: { x: 25, y: 9, w: 2, h: 2 } });
    state.waste.landfill = [{ tile: idx(world, 26, 10), stored: 5, remainder: 0 }];
    house(state, 27, 11);
    const before = snapshotBase(state);
    const funds = state.economy.funds;

    for (const replace of [undefined, true]) {
      expect(run(state, clinic(10, 10, replace)).result.issues).toEqual([{ code: 'occupied', tiles: [idx(world, 10, 10), idx(world, 11, 10)] }]);
      expect(run(state, clinic(20, 10, replace)).result.issues).toEqual([{ code: 'occupied', tiles: [idx(world, 20, 10), idx(world, 21, 10)] }]);
      expect(run(state, clinic(26, 10, replace)).result.issues).toEqual([
        { code: 'landfill_not_empty', tiles: [idx(world, 26, 10)] },
        { code: 'occupied', tiles: [idx(world, 27, 11)] },
      ]);
      expect(run(state, clinic(9, HIGHWAY_ROW, replace)).result.issues).toEqual([
        { code: 'occupied', tiles: [idx(world, 9, HIGHWAY_ROW), idx(world, 10, HIGHWAY_ROW)] },
      ]);
    }
    expect(state.economy.funds).toBe(funds);
    expect(changedTiles(before, state)).toEqual([]);
  });

  it('the money is checked for price and demolition together: one dollar short, nothing happens', () => {
    const make = (funds: number) => {
      const state = blankGame({ funds: 100_000 });
      house(state, 10, 10, { stage: 3 });
      state.economy.funds = funds;
      return state;
    };
    const total = SITE.cost + 30;
    const short = make(total - 1);
    const before = snapshotBase(short);
    const { result, spent } = run(short, clinic(10, 10, true));
    expect(result).toMatchObject({ ok: false, cost: total, issues: [{ code: 'insufficient_funds' }] });
    expect(result.affected).toHaveLength(4);
    expect(spent).toBe(0);
    expect(changedTiles(before, short)).toEqual([]);
    // Enough for the station alone is not enough.
    expect(validateCommand(make(SITE.cost), clinic(10, 10, true)).issues.map((i) => i.code)).toEqual(['insufficient_funds']);
    expect(run(make(total), clinic(10, 10, true))).toMatchObject({ result: { ok: true }, spent: total });
  });

  it('replace must be a boolean; validation leaves the state alone and the same log gives the same city', () => {
    const state = blankGame();
    expect(validateCommand(state, { ...clinic(10, 10), replace: 'yes' } as unknown as Command)).toMatchObject({
      ok: false,
      issues: [{ code: 'invalid_value' }],
    });
    const a = blankGame();
    const b = blankGame();
    for (const s of [a, b]) {
      house(s, 10, 10, { stage: 2 });
      house(s, 13, 10);
      run(s, { type: 'zone', rect: { x: 10, y: 14, w: 2, h: 2 }, zone: 'C' });
    }
    const rng = [...a.rng];
    const layers = snapshotBase(a);
    validateCommand(a, clinic(10, 10, true));
    expect(a.rng).toEqual(rng);
    expect(changedTiles(layers, a)).toEqual([]);
    for (const s of [a, b]) {
      expect(run(s, clinic(10, 10, true)).result.ok).toBe(true);
      expect(run(s, { type: 'placeBuilding', kind: 'park', x: 13, y: 10, replace: true }).result.ok).toBe(true);
      expect(run(s, { type: 'placeBuilding', kind: 'primary_school', x: 10, y: 14 }).result.ok).toBe(true);
    }
    expect(hashState(a)).toBe(hashState(b));
  });
});
