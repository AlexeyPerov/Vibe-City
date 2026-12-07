// The terrain rules of the map commands (P5-01, GAME_DESIGN proto-5 §1, DECISIONS P5-D06, AP-42–AP-45, AP-58).
import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { recomputeUtilities } from '../sim/utilities.ts';
import { WaterCode } from '../sim/water-grid.ts';
import type { GameState } from '../state.ts';
import { RoadType } from '../types.ts';
import { idx, PipeCode, PowerCode } from '../world/world.ts';
import { validateCommand } from './validate.ts';
import { blankGame, HIGHWAY_ROW, run, stampPlaceable } from './test-helpers.ts';
import { undoRefund } from './cmd-undo.ts';
import { applyCommandRecorded } from './apply.ts';
import { newContext } from './test-helpers.ts';
import { stateIssue, waterTilesIssue } from '../state-check.ts';

const ROAD = BALANCE.money.road.cost;
const { bridge, slope } = BALANCE.terrain;
/** Column of the river in these tests: x = 14..16, every row. */
const RIVER = [14, 15, 16];

/** A blank 32×32 map with the land at 20 m, a water level of 20 and a river (0 m) down columns 14–16. */
function riverGame(): GameState {
  const state = blankGame({ funds: 100_000 });
  const { world } = state;
  state.map.waterLevel = 20;
  world.elevation.fill(20);
  for (let y = 0; y < world.height; y++) for (const x of RIVER) world.elevation[idx(world, x, y)] = 0;
  return state;
}

const row = (y: number, x0: number, x1: number): { x: number; y: number }[] =>
  Array.from({ length: Math.abs(x1 - x0) + 1 }, (_, k) => ({ x: x0 + Math.sign(x1 - x0) * k, y }));

describe('roads on terrain: bridges and climbs (AP-43, AP-45)', () => {
  it('a straight road over the river is a bridge: its water tiles cost ×5 in the preview and in the charge', () => {
    const state = riverGame();
    const path = row(12, 10, 20);
    const preview = validateCommand(state, { type: 'buildRoad', path });
    const price = 8 * ROAD + 3 * ROAD * bridge.costFactor;
    expect(preview).toMatchObject({ ok: true, cost: price, issues: [] });
    const { result, spent } = run(state, { type: 'buildRoad', path });
    expect(result.affected).toHaveLength(11);
    expect(spent).toBe(price);
    for (const x of RIVER) expect(state.world.road[idx(state.world, x, 12)]).toBe(RoadType.Road);
    // The bridge joins both banks: one network.
    expect(state.world.roadNet[idx(state.world, 10, 12)]).toBe(state.world.roadNet[idx(state.world, 20, 12)]);
  });

  it('undo gives the bridge price back', () => {
    const state = riverGame();
    const cmd = { type: 'buildRoad' as const, path: row(12, 12, 18) };
    const funds = state.economy.funds;
    const { result, undo } = applyCommandRecorded(state, cmd, newContext());
    expect(result.ok).toBe(true);
    expect(undo).not.toBeNull();
    expect(undoRefund(state, undo!)).toBe(funds - state.economy.funds);
  });

  it('a bridge needs land at both ends on one line: a path ending on water or turning on it builds no bridge', () => {
    const state = riverGame();
    const ending = validateCommand(state, { type: 'buildRoad', path: row(12, 10, 15) });
    expect(ending.ok).toBe(true); // the land part still goes
    expect(ending.issues).toEqual([{ code: 'bridge_shape', tiles: [idx(state.world, 14, 12), idx(state.world, 15, 12)] }]);
    expect(ending.affected).toHaveLength(4);
    // East into the river, then south along it, then east out: an L on water.
    const turn = [...row(12, 12, 15), { x: 15, y: 13 }, ...row(13, 16, 18)];
    const turned = validateCommand(state, { type: 'buildRoad', path: turn });
    expect(turned.issues.map((i) => i.code)).toEqual(['bridge_shape']);
    expect(turned.issues[0]?.tiles).toHaveLength(4);
  });

  it(`a bridge spans at most ${bridge.maxLength} water tiles`, () => {
    const state = blankGame({ funds: 100_000 });
    const { world } = state;
    state.map.waterLevel = 20;
    world.elevation.fill(20);
    for (let x = 4; x < 4 + bridge.maxLength + 1; x++) world.elevation[idx(world, x, 12)] = 0;
    const tooLong = validateCommand(state, { type: 'buildRoad', path: row(12, 3, 5 + bridge.maxLength) });
    expect(tooLong.issues.map((i) => i.code)).toEqual(['bridge_too_long']);
    expect(tooLong.issues[0]?.tiles).toHaveLength(bridge.maxLength + 1);
    world.elevation[idx(world, 4 + bridge.maxLength, 12)] = 20;
    const longest = validateCommand(state, { type: 'buildRoad', path: row(12, 3, 4 + bridge.maxLength) });
    expect(longest).toMatchObject({ ok: true, issues: [] });
  });

  it(`a road climbs at most ${slope.road} m a tile; existing roads and the highway count as the path's ends`, () => {
    const state = blankGame({ funds: 100_000 });
    const { world } = state;
    for (let x = 0; x < 32; x++) for (let y = 0; y < 32; y++) world.elevation[idx(world, x, y)] = x >= 20 ? 10 + (x - 20) * slope.road : 10;
    expect(validateCommand(state, { type: 'buildRoad', path: row(10, 18, 25) })).toMatchObject({ ok: true, issues: [] });
    world.elevation[idx(world, 26, 10)] = 10 + 6 * slope.road + 1;
    const steep = validateCommand(state, { type: 'buildRoad', path: row(10, 18, 26) });
    expect(steep.issues).toEqual([{ code: 'too_steep', tiles: [idx(world, 25, 10), idx(world, 26, 10)] }]);
    // From the highway down a 5 m step: refused on the new tile only.
    world.elevation[idx(world, 3, HIGHWAY_ROW + 1)] = 15;
    const off = validateCommand(state, { type: 'buildRoad', path: [{ x: 3, y: HIGHWAY_ROW }, { x: 3, y: HIGHWAY_ROW + 1 }] });
    expect(off).toMatchObject({ ok: false, issues: [{ code: 'too_steep', tiles: [idx(world, 3, HIGHWAY_ROW + 1)] }] });
    // Nor beside a road across a cliff: a separate street along row 13 next to one on row 12 that is 6 m lower.
    run(state, { type: 'buildRoad', path: row(12, 2, 8) });
    for (let x = 2; x <= 8; x++) world.elevation[idx(world, x, 13)] = 16;
    const beside = validateCommand(state, { type: 'buildRoad', path: row(13, 2, 4) });
    expect(beside).toMatchObject({ ok: false, issues: [{ code: 'too_steep' }] });
    expect(beside.issues[0]?.tiles).toHaveLength(3);
  });
});

describe('zones, buildings and landfills on terrain (AP-42, AP-43, AP-58)', () => {
  it('zones skip water and slopes over 8 m; the price grows ×(1 + slope / 8) up to ×2', () => {
    const state = riverGame();
    const { world } = state;
    const z = validateCommand(state, { type: 'zone', zone: 'R', rect: { x: 12, y: 10, w: 5, h: 1 } });
    expect(z.issues).toEqual([{ code: 'on_water', tiles: RIVER.map((x) => idx(world, x, 10)) }]);
    expect(z.affected).toEqual([idx(world, 12, 10), idx(world, 13, 10)]);
    expect(z.cost).toBe(2 * BALANCE.money.zoneCost.low);

    // A slope of 4 m costs ×1.5, of 8 m ×2, over 8 m is refused.
    const flat = blankGame({ funds: 100_000 });
    const w = flat.world;
    w.elevation[idx(w, 5, 20)] = 4;
    w.elevation[idx(w, 8, 20)] = 8;
    w.elevation[idx(w, 11, 20)] = 9;
    const price = BALANCE.money.zoneCost.medium;
    expect(validateCommand(flat, { type: 'zone', zone: 'C', density: 'medium', rect: { x: 5, y: 20, w: 1, h: 1 } }).cost).toBe(price * 1.5);
    expect(validateCommand(flat, { type: 'zone', zone: 'C', density: 'medium', rect: { x: 8, y: 20, w: 1, h: 1 } }).cost).toBe(price * 2);
    const steep = validateCommand(flat, { type: 'zone', zone: 'C', density: 'medium', rect: { x: 11, y: 20, w: 1, h: 1 } });
    expect(steep).toMatchObject({ ok: false, issues: [{ code: 'too_steep', tiles: [idx(w, 11, 20)] }] });
    // The tiles around a 4 m bump are 4 m steep too: a 3×1 rect over it costs 3 × 1.5.
    expect(validateCommand(flat, { type: 'zone', zone: 'R', rect: { x: 4, y: 20, w: 3, h: 1 } }).cost).toBe(3 * 1.5 * BALANCE.money.zoneCost.low);
    // What the zone charged, its undo gives back.
    const { result, undo } = applyCommandRecorded(flat, { type: 'zone', zone: 'C', density: 'medium', rect: { x: 4, y: 20, w: 3, h: 1 } }, newContext());
    expect(result.ok).toBe(true);
    expect(undoRefund(flat, undo!)).toBe(3 * 1.5 * price);
  });

  it('a building on water or on a footprint rising over 4 m is refused with its reason', () => {
    const state = riverGame();
    const { world } = state;
    const wet = validateCommand(state, { type: 'placeBuilding', kind: 'police_station', x: 13, y: 10 });
    expect(wet.ok).toBe(false);
    expect(wet.issues.map((i) => i.code)).toEqual(['on_water']);
    expect(wet.issues[0]?.tiles).toEqual([idx(world, 14, 10), idx(world, 15, 10), idx(world, 14, 11), idx(world, 15, 11)]);
    // The 3×2 station on land rising 4 m: fine; 5 m: too steep (every tile).
    world.elevation[idx(world, 5, 10)] = 20 + slope.place;
    expect(validateCommand(state, { type: 'placeBuilding', kind: 'police_station', x: 4, y: 10 }).ok).toBe(true);
    world.elevation[idx(world, 5, 10)] = 21 + slope.place;
    const steep = validateCommand(state, { type: 'placeBuilding', kind: 'police_station', x: 4, y: 10 });
    expect(steep).toMatchObject({ ok: false, issues: [{ code: 'too_steep' }] });
    expect(steep.issues[0]?.tiles).toHaveLength(6);
  });

  it('a landfill is never on water', () => {
    const state = riverGame();
    const r = validateCommand(state, { type: 'zoneLandfill', rect: { x: 12, y: 10, w: 4, h: 2 } });
    expect(r.issues.map((i) => i.code)).toEqual(['on_water']);
    expect(r.affected).toHaveLength(4);
  });

  it('a beach stands on the shore with a long side to the water, turned 2×3 by a river; without water it is refused', () => {
    const state = riverGame();
    const { world } = state;
    const beach = placeableSpec('beach');
    // West bank of the river: the 2×3 facing east.
    const { result } = run(state, { type: 'placeBuilding', kind: 'beach', x: 12, y: 20 });
    expect(result.ok).toBe(true);
    const b = state.buildings.at(-1)!;
    expect(b).toMatchObject({ kind: 'beach', x: 12, y: 20, w: beach.h, h: beach.w, facing: 1 });
    // East bank: facing west.
    run(state, { type: 'placeBuilding', kind: 'beach', x: 17, y: 24 });
    expect(state.buildings.at(-1)).toMatchObject({ w: 2, h: 3, facing: 3 });
    // Inland: no water along a side.
    const inland = validateCommand(state, { type: 'placeBuilding', kind: 'beach', x: 3, y: 20 });
    expect(inland.ok).toBe(false);
    expect(inland.issues.map((i) => i.code)).toEqual(['beach_no_water']);
    // A sea to the north: the plain 3×2 facing north.
    for (let x = 0; x < 10; x++) world.elevation[idx(world, x, 26)] = 0;
    run(state, { type: 'placeBuilding', kind: 'beach', x: 3, y: 27 });
    expect(state.buildings.at(-1)).toMatchObject({ x: 3, y: 27, w: 3, h: 2, facing: 0 });
  });
});

describe('networks over water (DECISIONS P5-D06)', () => {
  it('a power line over the river carries power to the far bank; a pipe under it carries water', () => {
    const state = riverGame();
    const { world } = state;
    // The plant by the highway (it needs a road); the houses across the river.
    run(state, { type: 'placeBuilding', kind: 'coal_plant', x: 2, y: HIGHWAY_ROW + 1 });
    run(state, { type: 'zone', zone: 'R', rect: { x: 22, y: 6, w: 2, h: 2 } });
    recomputeUtilities(state);
    expect(world.power[idx(world, 22, 6)]).toBe(PowerCode.None);
    const line = run(state, { type: 'buildPowerLine', path: row(7, 6, 21) });
    expect(line.result.ok).toBe(true);
    expect(line.spent).toBe(16 * BALANCE.networks.powerLine.cost);
    expect(world.power[idx(world, 22, 6)]).toBe(PowerCode.On);

    // A pump on the west bank by the plant, a pipe under the river: water on the east bank.
    stampPlaceable(state, 'water_pump', 6, 10);
    recomputeUtilities(state);
    expect(world.water[idx(world, 24, 14)]).toBe(WaterCode.None);
    const pipe = run(state, { type: 'buildPipe', path: row(10, 7, 24) });
    expect(pipe.result.ok).toBe(true);
    expect(RIVER.every((x) => world.pipe[idx(world, x, 10)] === PipeCode.Pipe)).toBe(true);
    // The network now reaches the far bank (Short or On: how much water there is to spare is the pump's matter).
    expect(world.water[idx(world, 24, 14)]).not.toBe(WaterCode.None);
  });
});

describe('the state check (P5-01)', () => {
  it('refuses a zone or a building on water; a bridge, a line and a pipe there are fine', () => {
    const state = riverGame();
    const { world } = state;
    run(state, { type: 'buildRoad', path: row(12, 12, 18) });
    run(state, { type: 'buildPowerLine', path: row(20, 12, 18) });
    run(state, { type: 'buildPipe', path: row(22, 12, 18) });
    expect(stateIssue(state)).toBeNull();
    world.zone[idx(world, 15, 25)] = 1;
    expect(stateIssue(state)).toMatch(/is water and holds no zone/);
    world.zone[idx(world, 15, 25)] = 0;
    world.building[idx(world, 15, 25)] = 99;
    expect(waterTilesIssue(state)).toMatch(/is water and holds no building/);
  });
});
