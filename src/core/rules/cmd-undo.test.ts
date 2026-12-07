import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { hashState } from '../hash.ts';
import { monthIndexOf } from '../sim/clock.ts';
import { recomputeFields } from '../sim/fields.ts';
import { stepTick, type SimSystem } from '../sim/tick.ts';
import { completeConstructions } from '../sim/growth.ts';
import type { GameState } from '../state.ts';
import { DensityCode, RoadType, ZoneType } from '../types.ts';
import { idx } from '../world/world.ts';
import { applyCommandRecorded } from './apply.ts';
import { isUndoableCommand, packTile, undoDeadline, undoRefund, unpackTile } from './cmd-undo.ts';
import type { Command, IssueCode, UndoRecord } from './commands.ts';
import { blankGame, HIGHWAY_ROW, newContext, run, stampBuilding } from './test-helpers.ts';
import { validateCommand } from './validate.ts';

const ROW = HIGHWAY_ROW + 1;

/** Every base layer an action may touch, copied. */
function layers(state: GameState) {
  const { world } = state;
  return {
    zone: world.zone.slice(),
    density: world.density.slice(),
    road: world.road.slice(),
    building: world.building.slice(),
    tree: world.tree.slice(),
    access: world.access.slice(),
  };
}

/** Applies `cmd` like a tick does and returns its undo record (it must be undoable and accepted). */
function act(state: GameState, cmd: Command): UndoRecord {
  const { result, undo } = applyCommandRecorded(state, cmd, newContext());
  expect(result.ok, JSON.stringify(result.issues)).toBe(true);
  expect(undo).not.toBeNull();
  return undo!;
}

function undoCodes(state: GameState, record: UndoRecord): IssueCode[] {
  return validateCommand(state, { type: 'undo', action: record }).issues.map((i) => i.code);
}

/** Days pass without any system (only the calendar), so nothing but the clock changes. */
function passDays(state: GameState, days: number): void {
  for (let d = 0; d < days; d++) stepTick(state, [], []);
}

/**
 * Applies `cmd`, undoes it and checks the round trip: the base layers and access are as before, the money
 * and the month's capital outflows are back, the refund is exactly what was charged.
 */
function roundTrip(state: GameState, cmd: Command): { record: UndoRecord; charged: number } {
  const before = layers(state);
  const funds = state.economy.funds;
  const capital = state.economy.ledger.capitalOutflows;
  const record = act(state, cmd);
  const charged = funds - state.economy.funds;
  expect(charged).toBeGreaterThan(0);
  expect(undoRefund(state, record)).toBe(charged);

  const preview = validateCommand(state, { type: 'undo', action: record });
  expect(preview).toEqual({ ok: true, cost: 0, affected: record.tiles, issues: [], refund: charged });
  const { result, undo } = applyCommandRecorded(state, { type: 'undo', action: record }, newContext());
  expect(result).toEqual(preview);
  expect(undo).toBeNull(); // an undo is not undone again
  expect(state.economy.funds).toBe(funds);
  expect(state.economy.ledger.capitalOutflows).toBe(capital);
  expect(layers(state)).toEqual(before);
  return { record, charged };
}

describe('undo (P2-D52): each build action is reversed exactly and refunded', () => {
  it('only build commands are undoable', () => {
    const undoable = ['buildRoad', 'zone', 'zoneLandfill', 'setZoneDensity', 'placeBuilding'];
    const other: Command[] = [
      { type: 'bulldoze', rect: { x: 0, y: 0, w: 1, h: 1 } },
      { type: 'dezone', rect: { x: 0, y: 0, w: 1, h: 1 } },
      { type: 'setTaxRate', zone: 'R', rate: 7 },
      { type: 'takeLoan', amount: 10_000 },
      { type: 'setFunding', department: 'parks', level: 50 },
    ];
    for (const cmd of other) expect(isUndoableCommand(cmd), cmd.type).toBe(false);
    for (const type of undoable) expect(isUndoableCommand({ type } as Command), type).toBe(true);
    const state = blankGame();
    const { undo } = applyCommandRecorded(state, { type: 'setTaxRate', zone: 'R', rate: 9 }, newContext());
    expect(undo).toBeNull();
  });

  it('packs a tile into one number and back (P4-01: with its power line; P4-02: and its pipe)', () => {
    for (const [zone, density, tree, line, pipe] of [
      [0, 0, 0, 0, 0],
      [1, 3, 4, 0, 1],
      [4, 0, 2, 0, 2],
      [0, 0, 0, 1, 0],
      [0, 0, 255, 1, 2],
    ] as const) {
      expect(unpackTile(packTile(zone, density, tree, line, pipe))).toEqual({ zone, density, tree, line, pipe });
    }
  });

  it('a road over grass, trees, R zoning and an empty landfill: tiles, trees, zones and access come back', () => {
    const state = blankGame({ funds: 50_000 });
    const { world } = state;
    act(state, { type: 'zone', rect: { x: 6, y: ROW, w: 1, h: 2 }, zone: 'R', density: 'medium' });
    act(state, { type: 'zoneLandfill', rect: { x: 7, y: ROW + 1, w: 2, h: 2 } });
    world.tree[idx(world, 5, ROW + 1)] = 3;
    const path = [5, 6, 7, 8].map((x) => ({ x, y: ROW + 1 }));
    const { record, charged } = roundTrip(state, { type: 'buildRoad', path: [{ x: 5, y: ROW }, ...path] });
    expect(charged).toBe(5 * BALANCE.money.road.cost);
    expect(record.tiles).toHaveLength(5);
    expect(world.zone[idx(world, 6, ROW + 1)]).toBe(ZoneType.R);
    expect(world.density[idx(world, 6, ROW + 1)]).toBe(DensityCode.medium);
    expect(world.zone[idx(world, 7, ROW + 1)]).toBe(ZoneType.Landfill);
    expect(world.tree[idx(world, 5, ROW + 1)]).toBe(3);
  });

  it('R/C/I zoning, over grass and over another zone without a building; landfill over trees and zoning', () => {
    const state = blankGame({ funds: 50_000 });
    const { world } = state;
    world.tree[idx(world, 3, ROW + 2)] = 1;
    act(state, { type: 'zone', rect: { x: 2, y: ROW + 1, w: 2, h: 1 }, zone: 'C' });
    const zoned = roundTrip(state, { type: 'zone', rect: { x: 2, y: ROW + 1, w: 3, h: 2 }, zone: 'R', density: 'high' });
    expect(zoned.charged).toBe(6 * BALANCE.money.zoneCost.high);
    expect(world.zone[idx(world, 2, ROW + 1)]).toBe(ZoneType.C);
    expect(world.tree[idx(world, 3, ROW + 2)]).toBe(1); // zoning keeps trees, undo too
    const fill = roundTrip(state, { type: 'zoneLandfill', rect: { x: 2, y: ROW + 1, w: 3, h: 2 } });
    expect(fill.charged).toBe(6 * BALANCE.money.landfill.zoneCost);
    expect(world.tree[idx(world, 3, ROW + 2)]).toBe(1); // landfill cleared it, undo brings it back
  });

  it('density on empty and built lots: densities come back, the building stays as it is', () => {
    const state = blankGame({ funds: 50_000 });
    const { world } = state;
    act(state, { type: 'zone', rect: { x: 2, y: ROW + 1, w: 4, h: 1 }, zone: 'R' });
    act(state, { type: 'setZoneDensity', rect: { x: 4, y: ROW + 1, w: 1, h: 1 }, density: 'high' });
    const house = stampBuilding(state, { x: 3, y: ROW + 1 });
    const { record, charged } = roundTrip(state, { type: 'setZoneDensity', rect: { x: 2, y: ROW + 1, w: 4, h: 1 }, density: 'medium' });
    expect(record.tiles).toHaveLength(4); // the high tile goes down to medium too
    expect(charged).toBe(4 * BALANCE.money.zoneCost.medium);
    expect(record.buildings).toEqual([0, house.id, 0, 0]);
    expect(record.levels).toEqual([0, 1, 0, 0]);
    expect(world.density[idx(world, 4, ROW + 1)]).toBe(DensityCode.high);
    expect(world.building[idx(world, 3, ROW + 1)]).toBe(house.id);
  });

  it('a power plant over zoning and trees: the building goes, zones and trees come back, power is recomputed', () => {
    const state = blankGame({ funds: 50_000 });
    const { world } = state;
    act(state, { type: 'zone', rect: { x: 10, y: ROW, w: 1, h: 2 }, zone: 'I', density: 'low' });
    world.tree[idx(world, 11, ROW + 1)] = 4;
    const supply = state.stats.powerSupply;
    const before = state.buildings.length;
    const { record, charged } = roundTrip(state, { type: 'placeBuilding', kind: 'coal_plant', x: 10, y: ROW });
    expect(charged).toBe(placeableSpec('coal_plant').cost);
    expect(record.building).toBeGreaterThan(0);
    expect(state.buildings).toHaveLength(before);
    expect(state.buildingIndex.has(record.building!)).toBe(false);
    expect(state.stats.powerSupply).toBe(supply);
    expect(world.zone[idx(world, 10, ROW + 1)]).toBe(ZoneType.I);
    expect(world.tree[idx(world, 11, ROW + 1)]).toBe(4);
  });

  it('a civic building under construction and a working park: the park effect goes at once', () => {
    const state = blankGame({ funds: 100_000 });
    const { world } = state;
    world.tree[idx(world, 4, ROW)] = 2;
    roundTrip(state, { type: 'placeBuilding', kind: 'primary_school', x: 3, y: ROW });
    expect(world.tree[idx(world, 4, ROW)]).toBe(2);

    act(state, { type: 'zone', rect: { x: 8, y: ROW + 1, w: 3, h: 1 }, zone: 'R' });
    recomputeFields(state);
    const lot = idx(world, 9, ROW + 1);
    const plain = world.desirability[lot];
    const record = act(state, { type: 'placeBuilding', kind: 'park', x: 9, y: ROW });
    const construction: SimSystem[] = [{ name: 'construction', daily: completeConstructions }];
    for (let d = 0; d <= placeableSpec('park').buildDays; d++) stepTick(state, [], construction);
    expect(monthIndexOf(state.tick)).toBe(monthIndexOf(record.tick));
    expect(world.desirability[lot]).toBeGreaterThan(plain!);
    const { result, ctx } = run(state, { type: 'undo', action: record });
    expect(result.ok).toBe(true);
    expect(world.desirability[lot]).toBe(plain);
    expect(ctx.changes.buildingsRemoved).toEqual([record.building]);
  });
});

describe('undo of placements over zoned lots and buildings (P2-D53)', () => {
  it('a service building that cleared zoned lots of every density and trees: undone, lots, densities and trees come back', () => {
    const state = blankGame({ funds: 50_000 });
    const { world } = state;
    act(state, { type: 'zone', rect: { x: 10, y: ROW, w: 1, h: 2 }, zone: 'R', density: 'high' });
    act(state, { type: 'zone', rect: { x: 11, y: ROW, w: 1, h: 1 }, zone: 'C', density: 'medium' });
    world.tree[idx(world, 11, ROW + 1)] = 4;
    // With Shift too: nothing was in the way, so nothing was demolished. The 2×2 clinic covers all four lots.
    const { record, charged } = roundTrip(state, { type: 'placeBuilding', kind: 'clinic', x: 10, y: ROW, replace: true });
    expect(charged).toBe(placeableSpec('clinic').cost);
    expect(record.demolished).toBeUndefined();
    expect(world.zone[idx(world, 10, ROW + 1)]).toBe(ZoneType.R);
    expect(world.density[idx(world, 10, ROW + 1)]).toBe(DensityCode.high);
    expect(world.density[idx(world, 11, ROW)]).toBe(DensityCode.medium);
    expect(world.tree[idx(world, 11, ROW + 1)]).toBe(4);
  });

  it('a placement that replaced buildings is recorded with their count and cannot be undone', () => {
    const state = blankGame({ funds: 50_000 });
    const { world } = state;
    // The police station is 3×2: tiles 10..12 × ROW..ROW + 1.
    const { w, h } = placeableSpec('police_station');
    expect([w, h]).toEqual([3, 2]);
    act(state, { type: 'zone', rect: { x: 10, y: ROW, w: 4, h: 2 }, zone: 'R' });
    stampBuilding(state, { x: 10, y: ROW });
    stampBuilding(state, { x: 11, y: ROW + 1, stage: 2 });
    stampBuilding(state, { x: 13, y: ROW }); // outside the footprint: stays
    const funds = state.economy.funds;
    const record = act(state, { type: 'placeBuilding', kind: 'police_station', x: 10, y: ROW, replace: true });
    expect(funds - state.economy.funds).toBe(placeableSpec('police_station').cost + 10 + 20);
    expect(record.demolished).toBe(2);
    expect(record.tiles).toEqual([
      idx(world, 10, ROW),
      idx(world, 11, ROW),
      idx(world, 12, ROW),
      idx(world, 10, ROW + 1),
      idx(world, 11, ROW + 1),
      idx(world, 12, ROW + 1),
    ]);
    expect(world.building[idx(world, 13, ROW)]).not.toBe(0);
    expect(undoCodes(state, record)).toEqual(['undo_demolished']);
    const { result, spent } = run(state, { type: 'undo', action: record });
    expect(result.ok).toBe(false);
    expect(spent).toBe(0);
    expect(state.buildingIndex.get(record.building!)?.kind).toBe('police_station');
    // A forged count is checked for its form.
    for (const demolished of [0, 1.5, -1]) {
      expect(undoCodes(state, { ...record, demolished }), String(demolished)).toEqual(['invalid_value']);
    }
    const road = act(state, { type: 'buildRoad', path: [{ x: 20, y: ROW }] });
    expect(undoCodes(state, { ...road, demolished: 1 })).toEqual(['invalid_value']);
  });

  it('a replaced 2×2 partly outside the footprint: the record keeps the footprint only', () => {
    const state = blankGame({ funds: 50_000 });
    const { world } = state;
    act(state, { type: 'zone', rect: { x: 11, y: ROW, w: 2, h: 2 }, zone: 'R', density: 'high' });
    stampBuilding(state, { x: 11, y: ROW, w: 2, h: 2, stage: 3 });
    const { result, undo } = applyCommandRecorded(state, { type: 'placeBuilding', kind: 'primary_school', x: 10, y: ROW, replace: true }, newContext());
    expect(result.affected).toHaveLength(6);
    expect(undo).toMatchObject({ demolished: 1, tiles: [idx(world, 10, ROW), idx(world, 11, ROW), idx(world, 10, ROW + 1), idx(world, 11, ROW + 1)] });
    expect(undoCodes(state, undo!)).toEqual(['undo_demolished']);
  });
});

describe('undo (P2-D52): refused once the month has closed or the world has changed', () => {
  it('until the month closes: the last day still works, the first day of the next month does not', () => {
    const state = blankGame({ funds: 50_000 });
    passDays(state, 20);
    const record = act(state, { type: 'placeBuilding', kind: 'water_pump', x: 6, y: ROW });
    expect(undoDeadline(record)).toBe(30);
    passDays(state, 9); // tick 29: the month's last day, not yet run
    expect(undoCodes(state, record)).toEqual([]);
    passDays(state, 1);
    expect(state.tick).toBe(30);
    expect(validateCommand(state, { type: 'undo', action: record })).toMatchObject({ ok: false, issues: [{ code: 'undo_expired' }] });
  });

  it('a road: part of it bulldozed → changed; a building within 3 tiles since → built; one farther away is fine', () => {
    const state = blankGame({ funds: 50_000 });
    const path = [3, 4, 5, 6].map((y) => ({ x: 10, y: ROW + y - 3 }));
    const record = act(state, { type: 'buildRoad', path });
    stampBuilding(state, { x: 20, y: ROW + 1 }); // far: not along it
    expect(undoCodes(state, record)).toEqual([]);
    const near = stampBuilding(state, { x: 13, y: ROW + 2 }); // 3 tiles from x = 10
    const refused = validateCommand(state, { type: 'undo', action: record });
    expect(refused).toMatchObject({ ok: false, issues: [{ code: 'undo_built', tiles: [idx(state.world, 13, ROW + 2)] }] });
    state.world.building[idx(state.world, 13, ROW + 2)] = 0;
    state.buildings.splice(state.buildings.indexOf(near), 1);
    state.buildingIndex.delete(near.id);
    expect(undoCodes(state, record)).toEqual([]);
    run(state, { type: 'bulldoze', rect: { x: 10, y: ROW + 1, w: 1, h: 1 } });
    expect(undoCodes(state, record)).toEqual(['undo_changed']);
  });

  it('zoning: a building on a lot → built; a dezoned or rezoned lot → changed', () => {
    const state = blankGame({ funds: 50_000 });
    const record = act(state, { type: 'zone', rect: { x: 2, y: ROW + 1, w: 3, h: 1 }, zone: 'R' });
    expect(undoCodes(state, record)).toEqual([]);
    stampBuilding(state, { x: 3, y: ROW + 1 });
    expect(undoCodes(state, record)).toEqual(['undo_built']);
    const other = act(state, { type: 'zone', rect: { x: 6, y: ROW + 1, w: 2, h: 1 }, zone: 'C' });
    run(state, { type: 'setZoneDensity', rect: { x: 6, y: ROW + 1, w: 1, h: 1 }, density: 'high' });
    expect(undoCodes(state, other)).toEqual(['undo_changed']);
  });

  it('landfill: a tile with contents or dezoned → changed; density: a building that grew → built', () => {
    const state = blankGame({ funds: 50_000 });
    const fill = act(state, { type: 'zoneLandfill', rect: { x: 2, y: ROW + 1, w: 2, h: 2 } });
    state.waste.landfill = [{ tile: fill.tiles[0]!, stored: 5, remainder: 0 }];
    expect(undoCodes(state, fill)).toEqual(['undo_changed']);

    act(state, { type: 'zone', rect: { x: 8, y: ROW + 1, w: 2, h: 1 }, zone: 'R' });
    const house = stampBuilding(state, { x: 8, y: ROW + 1 });
    const dense = act(state, { type: 'setZoneDensity', rect: { x: 8, y: ROW + 1, w: 2, h: 1 }, density: 'medium' });
    expect(undoCodes(state, dense)).toEqual([]);
    house.stage = 2;
    expect(undoCodes(state, dense)).toEqual(['undo_built']);
    house.stage = 1;
    stampBuilding(state, { x: 9, y: ROW + 1 }); // the empty lot got a house
    expect(undoCodes(state, dense)).toEqual(['undo_built']);
  });

  it('a placed building that was bulldozed (and another put in its place) → changed', () => {
    const state = blankGame({ funds: 50_000 });
    const record = act(state, { type: 'placeBuilding', kind: 'water_pump', x: 6, y: ROW });
    run(state, { type: 'bulldoze', rect: { x: 6, y: ROW, w: 1, h: 1 } });
    expect(undoCodes(state, record)).toEqual(['undo_changed']);
    act(state, { type: 'placeBuilding', kind: 'water_pump', x: 6, y: ROW });
    expect(undoCodes(state, record)).toEqual(['undo_changed']); // a new id: not the one it placed
  });

  it('a malformed record or one that would refund more than the month spent is invalid', () => {
    const state = blankGame({ funds: 50_000 });
    const record = act(state, { type: 'buildRoad', path: [{ x: 3, y: ROW }] });
    const bad: unknown[] = [
      null,
      { ...record, cmd: { type: 'bulldoze', rect: { x: 0, y: 0, w: 1, h: 1 } } },
      { ...record, tick: state.tick + 1 },
      { ...record, tiles: [] },
      { ...record, tiles: [record.tiles[0], record.tiles[0]], before: [0, 0] },
      { ...record, before: [packTile(1, 0, 0)] }, // R without a density
      { ...record, since: state.nextBuildingId + 1 },
    ];
    for (const action of bad) {
      expect(validateCommand(state, { type: 'undo', action } as Command).issues[0]?.code, JSON.stringify(action)).toBe('invalid_value');
    }
    state.economy.ledger.capitalOutflows = 0; // as if the month had not paid for it
    expect(undoCodes(state, record)).toEqual(['invalid_value']);
  });
});

describe('undo (P2-D52): determinism', () => {
  it('a log with undos replays to the same hash, also after a JSON round trip', () => {
    const script: [number, Command][] = [];
    const live = blankGame({ funds: 50_000 });
    const start = JSON.stringify(hashState(live));
    const apply = (cmd: Command) => {
      const tick = live.tick;
      const { result, undo } = applyCommandRecorded(live, cmd, newContext());
      expect(result.ok).toBe(true);
      script.push([tick, cmd]);
      return undo!;
    };
    const road = apply({ type: 'buildRoad', path: [3, 4, 5, 6, 7].map((y) => ({ x: 12, y: ROW + y - 3 })) });
    passDays(live, 2);
    const plant = apply({ type: 'placeBuilding', kind: 'coal_plant', x: 13, y: ROW + 1 });
    apply({ type: 'undo', action: plant });
    apply({ type: 'undo', action: road });
    passDays(live, 3);
    apply({ type: 'zone', rect: { x: 2, y: ROW + 1, w: 3, h: 3 }, zone: 'R' });

    const replay = blankGame({ funds: 50_000 });
    expect(JSON.stringify(hashState(replay))).toBe(start);
    const log = JSON.parse(JSON.stringify(script)) as [number, Command][];
    while (replay.tick < live.tick) stepTick(replay, log.filter(([t]) => t === replay.tick).map(([, c]) => c), []);
    stepTick(replay, log.filter(([t]) => t === replay.tick).map(([, c]) => c), []);
    stepTick(live, [], []);
    expect(hashState(replay)).toBe(hashState(live));
    expect(replay.world.road[idx(replay.world, 12, ROW + 2)]).toBe(RoadType.None);
  });
});
