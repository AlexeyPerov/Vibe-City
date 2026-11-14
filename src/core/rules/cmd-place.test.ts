import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { hashState } from '../hash.ts';
import type { GameState } from '../state.ts';
import { CIVIC_KINDS, DensityCode, RoadType, ZoneType } from '../types.ts';
import type { Building, NewBuilding } from '../world/buildings.ts';
import { streetWasteAt } from '../world/waste-store.ts';
import { idx } from '../world/world.ts';
import { demolitionCost } from './cmd-bulldoze.ts';
import { placementClearance } from './cmd-place.ts';
import { PLANNED_PLACEMENTS, type Command } from './commands.ts';
import { blankGame, changedTiles, HIGHWAY_ROW, run, snapshotBase, stampBuilding } from './test-helpers.ts';
import { validateCommand } from './validate.ts';

const { power_plant: PLANT, water_pump: PUMP } = BALANCE.utilities;

const place = (kind: 'power_plant' | 'water_pump', x: number, y: number): Command => ({ type: 'placeBuilding', kind, x, y });

describe('placeBuilding', () => {
  it('puts an active plant on free grass, clears zones and trees, charges its cost', () => {
    const state = blankGame();
    const { world } = state;
    expect(run(state, { type: 'zone', rect: { x: 10, y: 10, w: 2, h: 1 }, zone: 'R' }).result.ok).toBe(true);
    world.tree[idx(world, 11, 11)] = 3;
    const before = snapshotBase(state);
    const funds = state.economy.funds;

    const preview = validateCommand(state, place('power_plant', 10, 10));
    const { result, ctx, spent } = run(state, place('power_plant', 10, 10));

    const footprint = [idx(world, 10, 10), idx(world, 11, 10), idx(world, 10, 11), idx(world, 11, 11)];
    expect(result).toEqual({ ok: true, cost: PLANT.cost, affected: footprint, issues: [] });
    expect(preview).toEqual(result);
    expect(spent).toBe(PLANT.cost);
    expect(state.economy.funds).toBe(funds - PLANT.cost);
    expect(changedTiles(before, state)).toEqual(footprint);

    const building = state.buildings.at(-1)!;
    expect(building).toMatchObject({ kind: 'power_plant', x: 10, y: 10, w: 2, h: 2, level: 1, state: 'active' });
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

  it('roads, the highway and placed buildings under the footprint are occupied, houses in the way: nothing is placed', () => {
    const state = blankGame();
    const { world } = state;
    expect(run(state, { type: 'buildRoad', path: [{ x: 5, y: 5 }, { x: 5, y: 6 }] }).result.ok).toBe(true);
    const house = stampBuilding(state, { x: 20, y: 20 });
    const pump = stampBuilding(state, { kind: 'water_pump', x: 25, y: 20 });
    const funds = state.economy.funds;
    const before = snapshotBase(state);

    const onRoad = run(state, place('power_plant', 4, 5));
    expect(onRoad.result).toEqual({
      ok: false,
      cost: 0,
      affected: [],
      issues: [{ code: 'occupied', tiles: [idx(world, 5, 5), idx(world, 5, 6)] }],
    });
    expect(run(state, place('water_pump', 7, HIGHWAY_ROW)).result.issues).toEqual([
      { code: 'occupied', tiles: [idx(world, 7, HIGHWAY_ROW)] },
    ]);
    expect(run(state, place('power_plant', 24, 19)).result.issues).toEqual([
      { code: 'occupied', tiles: [idx(world, pump.x, pump.y)] },
    ]);
    // A house is replaced only on request (P2-D53).
    expect(run(state, place('power_plant', 19, 19)).result.issues).toEqual([
      { code: 'buildings_in_way', tiles: [idx(world, house.x, house.y)] },
    ]);
    expect(state.economy.funds).toBe(funds);
    expect(changedTiles(before, state)).toEqual([]);
    expect(world.road[idx(world, 5, 5)]).toBe(RoadType.Road);
  });

  it('a footprint leaving the map is out_of_bounds', () => {
    const state = blankGame();
    for (const [x, y] of [[31, 10], [10, 31], [-1, 10], [10, -1], [40, 40]] as const) {
      expect(validateCommand(state, place('power_plant', x, y)), `${x},${y}`).toMatchObject({
        ok: false,
        affected: [],
        issues: [{ code: 'out_of_bounds' }],
      });
    }
    expect(validateCommand(state, place('water_pump', 32, 0)).issues[0]?.code).toBe('out_of_bounds');
  });

  it('is rejected whole without enough money, and while funds are negative (D-20)', () => {
    const short = blankGame({ funds: PLANT.cost - 1 });
    const { result, spent } = run(short, place('power_plant', 10, 10));
    expect(result.ok).toBe(false);
    expect(result.issues.map((i) => i.code)).toEqual(['insufficient_funds']);
    expect(spent).toBe(0);
    expect(short.buildings).toEqual([]);

    expect(run(blankGame({ funds: PLANT.cost }), place('power_plant', 10, 10)).result.ok).toBe(true);
    expect(run(blankGame({ funds: -1 }), place('water_pump', 10, 10)).result.issues.map((i) => i.code)).toEqual([
      'insufficient_funds',
    ]);
  });

  it('rejects malformed commands from the debug console', () => {
    const state = blankGame();
    const bad = [
      { type: 'placeBuilding', kind: 'stadium', x: 1, y: 1 },
      { type: 'placeBuilding', kind: 'R', x: 1, y: 1 },
      { type: 'placeBuilding', kind: 'water_pump', x: 1.5, y: 1 },
      { type: 'placeBuilding', kind: 'water_pump', x: 1 },
    ] as unknown as Command[];
    for (const cmd of bad) {
      expect(validateCommand(state, cmd)).toMatchObject({ ok: false, issues: [{ code: 'invalid_value' }] });
    }
  });

  it('every civic kind is placeable: no planned placement is left (P2-02, P2-04, P2-05)', () => {
    const state = blankGame();
    expect(Object.keys(PLANNED_PLACEMENTS)).toEqual([]);
    for (const kind of CIVIC_KINDS) {
      const result = validateCommand(state, { type: 'placeBuilding', kind, x: 10, y: 10 });
      expect(result.ok, kind).toBe(true);
    }
  });

  it('bulldozing a utility costs 20% of its price and removes it whole', () => {
    const state = blankGame();
    run(state, place('power_plant', 10, 10));
    run(state, place('water_pump', 14, 10));
    const plant = state.buildings[0]!;

    const { result, spent, ctx } = run(state, { type: 'bulldoze', rect: { x: 11, y: 11, w: 1, h: 1 } });
    expect(result.ok).toBe(true);
    expect(spent).toBe(PLANT.cost * BALANCE.costs.utilityDemolishShare);
    expect(spent).toBe(1000);
    expect(ctx.changes.buildingsRemoved).toEqual([plant.id]);
    expect(state.world.building[idx(state.world, 10, 10)]).toBe(0);

    expect(run(state, { type: 'bulldoze', rect: { x: 14, y: 10, w: 1, h: 1 } }).spent).toBe(300);
    expect(state.buildings).toEqual([]);
  });

  it('draws the appearance variant from the simulation RNG; validation leaves the RNG alone', () => {
    const a = blankGame();
    const b = blankGame();
    const rng = [...a.rng];
    validateCommand(a, place('power_plant', 10, 10));
    expect(a.rng).toEqual(rng);
    run(a, place('power_plant', 10, 10));
    run(b, place('power_plant', 10, 10));
    expect(a.rng).not.toEqual(rng);
    expect(a.buildings[0]?.variant).toBe(b.buildings[0]?.variant);
  });

  it('power and water follow at once: a plant next to a connected road powers the zones around it', () => {
    const state = blankGame();
    const { world } = state;
    const path = [5, 6, 7, 8, 9].map((y) => ({ x: 5, y }));
    run(state, { type: 'buildRoad', path });
    run(state, { type: 'zone', rect: { x: 6, y: 8, w: 2, h: 2 }, zone: 'R' });
    expect(world.power[idx(world, 6, 8)]).toBe(0);

    const { ctx } = run(state, place('power_plant', 6, 5));
    expect(world.power[idx(world, 6, 8)]).toBe(1);
    expect(world.power[idx(world, 7, 9)]).toBe(1);
    expect(ctx.changes.dirty.tiles.overlays.has(idx(world, 6, 8))).toBe(true);
    expect(state.stats.powerSupply).toBe(PLANT.capacity);
  });
});

describe('placeBuilding over zoned lots and buildings (P2-D53)', () => {
  const FIRE = placeableSpec('fire_station');
  const fire = (x: number, y: number, replace?: boolean): Command =>
    replace === undefined ? { type: 'placeBuilding', kind: 'fire_station', x, y } : { type: 'placeBuilding', kind: 'fire_station', x, y, replace };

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
    const preview = validateCommand(state, fire(10, 10));
    const { result, spent, ctx } = run(state, fire(10, 10));
    expect(result).toEqual({ ok: true, cost: FIRE.cost, affected: footprint, issues: [] });
    expect(preview).toEqual(result);
    expect(spent).toBe(FIRE.cost);
    expect(state.economy.funds).toBe(funds - FIRE.cost);
    expect(changedTiles(before, state)).toEqual(footprint);
    for (const i of footprint) {
      expect(world.zone[i]).toBe(ZoneType.None);
      expect(world.density[i]).toBe(DensityCode.none);
      expect(world.tree[i]).toBe(0);
    }
    expect(state.buildings.at(-1)).toMatchObject({ kind: 'fire_station', x: 10, y: 10, state: 'construction' });
    expect([...ctx.changes.dirty.tiles.ground].sort((a, b) => a - b)).toEqual(footprint.slice(0, 3));
    // Shift over free land is the same placement: nothing in the way, nothing extra.
    const other = blankGame();
    expect(validateCommand(other, fire(10, 10, true))).toEqual(validateCommand(other, fire(10, 10)));
  });

  it('R/C/I buildings in the way: refused without replace; with it they go as the bulldozer takes them, at its price on top', () => {
    const state = blankGame();
    const { world } = state;
    const home = house(state, 10, 10, { level: 2 });
    home.waste = 7;
    const shop = house(state, 11, 10, { kind: 'C', level: 1 });
    const ruin = house(state, 10, 11, { state: 'abandoned', abandonCause: 'fire' });
    const site = house(state, 11, 11, { state: 'construction' });
    const before = snapshotBase(state);
    const funds = state.economy.funds;
    const footprint = [idx(world, 10, 10), idx(world, 11, 10), idx(world, 10, 11), idx(world, 11, 11)];
    const demolition = demolitionCost(home) + demolitionCost(shop) + demolitionCost(ruin) + demolitionCost(site);
    expect(demolition).toBe(20 + 10 + 5 + 10);

    expect(run(state, fire(10, 10)).result).toEqual({
      ok: false,
      cost: 0,
      affected: [],
      issues: [{ code: 'buildings_in_way', tiles: footprint }],
    });
    expect(run(state, fire(10, 10, false)).result.issues.map((i) => i.code)).toEqual(['buildings_in_way']);
    expect(changedTiles(before, state)).toEqual([]);

    const c = placementClearance(state, footprint);
    expect(c).toMatchObject({ buildings: [home.id, shop.id, ruin.id, site.id], demolished: footprint.slice().sort((a, b) => a - b), demolition });
    // Finished ones only: the stage-2 home and the shop; the ruin and the site house nobody.
    expect(c.residents).toBe(BALANCE.buildings.capacity.R[2]);
    expect(c.jobs).toBe(BALANCE.buildings.capacity.C[1]);

    const preview = validateCommand(state, fire(10, 10, true));
    const { result, spent, ctx } = run(state, fire(10, 10, true));
    expect(result).toEqual({ ok: true, cost: FIRE.cost + demolition, affected: footprint, issues: [] });
    expect(preview).toEqual(result);
    expect(spent).toBe(FIRE.cost + demolition);
    expect(state.economy.funds).toBe(funds - FIRE.cost - demolition);
    expect(state.economy.ledger.capitalOutflows).toBeGreaterThanOrEqual(FIRE.cost + demolition);
    expect(ctx.changes.buildingsRemoved).toEqual([home.id, shop.id, ruin.id, site.id]);
    for (const id of [home.id, shop.id, ruin.id, site.id]) expect(state.buildingIndex.has(id)).toBe(false);
    const station = state.buildings.at(-1)!;
    expect(station).toMatchObject({ kind: 'fire_station', x: 10, y: 10 });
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
    const big = house(state, 11, 10, { w: 2, level: 3 });
    const before = snapshotBase(state);
    const footprint = [idx(world, 10, 10), idx(world, 11, 10), idx(world, 10, 11), idx(world, 11, 11)];
    const outside = [idx(world, 12, 10), idx(world, 12, 11)];

    expect(run(state, fire(10, 10)).result.issues).toEqual([{ code: 'buildings_in_way', tiles: [idx(world, 11, 10), idx(world, 11, 11)] }]);
    expect(placementClearance(state, footprint).demolished).toEqual([idx(world, 11, 10), idx(world, 12, 10), idx(world, 11, 11), idx(world, 12, 11)]);
    const { result, spent } = run(state, fire(10, 10, true));
    expect(result).toEqual({ ok: true, cost: FIRE.cost + demolitionCost(big), affected: [...footprint, ...outside], issues: [] });
    expect(spent).toBe(FIRE.cost + 10 * 3 * 4);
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
    run(state, { type: 'zoneLandfill', rect: { x: 26, y: 10, w: 1, h: 1 } });
    state.waste.landfill = [{ tile: idx(world, 26, 10), stored: 5, remainder: 0 }];
    house(state, 27, 11);
    const before = snapshotBase(state);
    const funds = state.economy.funds;

    for (const replace of [undefined, true]) {
      expect(run(state, fire(10, 10, replace)).result.issues).toEqual([{ code: 'occupied', tiles: [idx(world, 10, 10), idx(world, 11, 10)] }]);
      expect(run(state, fire(20, 10, replace)).result.issues).toEqual([{ code: 'occupied', tiles: [idx(world, 20, 10), idx(world, 21, 10)] }]);
      expect(run(state, fire(26, 10, replace)).result.issues).toEqual([
        { code: 'landfill_not_empty', tiles: [idx(world, 26, 10)] },
        { code: 'occupied', tiles: [idx(world, 27, 11)] },
      ]);
      expect(run(state, fire(9, HIGHWAY_ROW, replace)).result.issues).toEqual([
        { code: 'occupied', tiles: [idx(world, 9, HIGHWAY_ROW), idx(world, 10, HIGHWAY_ROW)] },
      ]);
    }
    expect(state.economy.funds).toBe(funds);
    expect(changedTiles(before, state)).toEqual([]);
  });

  it('the money is checked for price and demolition together: one dollar short, nothing happens', () => {
    const make = (funds: number) => {
      const state = blankGame({ funds: 100_000 });
      house(state, 10, 10, { level: 3 });
      state.economy.funds = funds;
      return state;
    };
    const total = FIRE.cost + 30;
    const short = make(total - 1);
    const before = snapshotBase(short);
    const { result, spent } = run(short, fire(10, 10, true));
    expect(result).toMatchObject({ ok: false, cost: total, issues: [{ code: 'insufficient_funds' }] });
    expect(result.affected).toHaveLength(4);
    expect(spent).toBe(0);
    expect(changedTiles(before, short)).toEqual([]);
    // Enough for the station alone is not enough.
    expect(validateCommand(make(FIRE.cost), fire(10, 10, true)).issues.map((i) => i.code)).toEqual(['insufficient_funds']);
    expect(run(make(total), fire(10, 10, true))).toMatchObject({ result: { ok: true }, spent: total });
  });

  it('replace must be a boolean; validation leaves the state alone and the same log gives the same city', () => {
    const state = blankGame();
    expect(validateCommand(state, { ...fire(10, 10), replace: 'yes' } as unknown as Command)).toMatchObject({
      ok: false,
      issues: [{ code: 'invalid_value' }],
    });
    const a = blankGame();
    const b = blankGame();
    for (const s of [a, b]) {
      house(s, 10, 10, { level: 2 });
      house(s, 13, 10);
      run(s, { type: 'zone', rect: { x: 10, y: 14, w: 2, h: 2 }, zone: 'C' });
    }
    const rng = [...a.rng];
    const layers = snapshotBase(a);
    validateCommand(a, fire(10, 10, true));
    expect(a.rng).toEqual(rng);
    expect(changedTiles(layers, a)).toEqual([]);
    for (const s of [a, b]) {
      expect(run(s, fire(10, 10, true)).result.ok).toBe(true);
      expect(run(s, { type: 'placeBuilding', kind: 'park', x: 13, y: 10, replace: true }).result.ok).toBe(true);
      expect(run(s, { type: 'placeBuilding', kind: 'school', x: 10, y: 14 }).result.ok).toBe(true);
    }
    expect(hashState(a)).toBe(hashState(b));
  });
});
