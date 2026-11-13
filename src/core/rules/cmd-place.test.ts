import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { RoadType, ZoneType, type CivicKind } from '../types.ts';
import { idx } from '../world/world.ts';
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

  it('roads, the highway and buildings under the footprint are occupied: nothing is placed', () => {
    const state = blankGame();
    const { world } = state;
    expect(run(state, { type: 'buildRoad', path: [{ x: 5, y: 5 }, { x: 5, y: 6 }] }).result.ok).toBe(true);
    const house = stampBuilding(state, { x: 20, y: 20 });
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
    expect(run(state, place('power_plant', 19, 19)).result.issues).toEqual([
      { code: 'occupied', tiles: [idx(world, house.x, house.y)] },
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

  it('civic kinds have a contract but no handler yet: not_implemented names the owner task (P2-00)', () => {
    const state = blankGame();
    // P2-02 places parks and plazas, P2-04 the four services; waste plants wait for P2-05.
    expect(Object.keys(PLANNED_PLACEMENTS)).toEqual(['recycling_center', 'incinerator']);
    for (const [kind, task] of Object.entries(PLANNED_PLACEMENTS)) {
      const result = validateCommand(state, { type: 'placeBuilding', kind: kind as CivicKind, x: 10, y: 10 });
      expect(result).toMatchObject({ ok: false, cost: 0, issues: [{ code: 'not_implemented' }] });
      expect(result.issues[0]?.detail).toContain(task);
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
