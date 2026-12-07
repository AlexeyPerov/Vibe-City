import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { computeStats } from '../sim/economy.ts';
import { DensityCode, RoadType, ZoneType, type TileIndex, type ZoneDensity } from '../types.ts';
import { footprintTiles } from '../world/buildings.ts';
import { densityAt, setZone } from '../world/density.ts';
import { idx, type World } from '../world/world.ts';
import type { Command } from './commands.ts';
import { zoneChangeCost } from './cmd-density.ts';
import { blankGame, changedTiles, run, snapshotBase, stampBuilding } from './test-helpers.ts';
import { validateCommand } from './validate.ts';

const PRICE = BALANCE.money.zoneCost;

/** Zones the rectangle directly (no command, no cost). */
function zoneAt(world: World, zone: ZoneType, density: ZoneDensity, x: number, y: number, w = 1, h = 1): void {
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) setZone(world, idx(world, xx, yy), zone, density);
}

/** Tiles whose density differs from `before`, ascending. */
function densityChanged(before: ArrayLike<number>, world: World): TileIndex[] {
  const out: TileIndex[] = [];
  for (let i = 0; i < world.density.length; i++) if (before[i] !== world.density[i]) out.push(i);
  return out;
}

describe('setZoneDensity (P2-01, GAME_DESIGN proto-2 §1)', () => {
  it('changes zoned tiles with and without buildings, keeps the buildings, charges the target price per changed tile', () => {
    const state = blankGame();
    const { world } = state;
    zoneAt(world, ZoneType.R, 'low', 10, 10, 3, 1);
    zoneAt(world, ZoneType.C, 'high', 10, 11, 3, 1);
    const house = stampBuilding(state, { x: 11, y: 10, stage: 2 });
    const shop = stampBuilding(state, { kind: 'C', x: 12, y: 11, stage: 3 });
    const records = JSON.stringify(state.buildings);
    const base = snapshotBase(state);
    const density = world.density.slice();

    const cmd: Command = { type: 'setZoneDensity', rect: { x: 10, y: 10, w: 3, h: 2 }, density: 'medium' };
    const preview = validateCommand(state, cmd);
    const { result, spent, ctx } = run(state, cmd);
    expect(result).toEqual(preview);
    expect(result).toMatchObject({ ok: true, cost: 6 * PRICE.medium, issues: [] });
    expect(spent).toBe(6 * PRICE.medium);
    expect(result.affected).toEqual(densityChanged(density, world));
    expect([...ctx.changes.dirty.tiles.ground]).toEqual(result.affected);
    // Zones, roads, buildings and trees stay; the records are untouched.
    expect(changedTiles(base, state)).toEqual([]);
    expect(JSON.stringify(state.buildings)).toBe(records);
    expect([densityAt(world, idx(world, house.x, house.y)), densityAt(world, idx(world, shop.x, shop.y))]).toEqual(['medium', 'medium']);
    expect(ctx.changes.buildingsChanged).toEqual([]);
    expect(ctx.events).toEqual([]);
  });

  it('skips roads, landfill, tiles already at the density (free) and unzoned land (silently)', () => {
    const state = blankGame();
    const { world } = state;
    zoneAt(world, ZoneType.I, 'high', 10, 10, 4, 1);
    world.road[idx(world, 14, 10)] = RoadType.Road;
    zoneAt(world, ZoneType.R, 'low', 15, 10);
    setZone(world, idx(world, 16, 10), ZoneType.Landfill);
    const { result, spent } = run(state, { type: 'setZoneDensity', rect: { x: 9, y: 10, w: 9, h: 1 }, density: 'high' });
    expect(result.issues).toEqual([
      { code: 'same_density', tiles: [10, 11, 12, 13].map((x) => idx(world, x, 10)) },
      { code: 'on_road', tiles: [idx(world, 14, 10)] },
      { code: 'special_zone', tiles: [idx(world, 16, 10)] },
    ]);
    expect(result.affected).toEqual([idx(world, 15, 10)]);
    expect(spent).toBe(PRICE.high);
    expect([world.zone[idx(world, 16, 10)], densityAt(world, idx(world, 16, 10))]).toEqual([ZoneType.Landfill, 'none']);
    expect([world.zone[idx(world, 9, 10)], densityAt(world, idx(world, 9, 10))]).toEqual([ZoneType.None, 'none']);

    // A repeat costs nothing and is not ok; unzoned land alone has nothing to do.
    const again = run(state, { type: 'setZoneDensity', rect: { x: 10, y: 10, w: 6, h: 1 }, density: 'high' });
    expect(again.result).toMatchObject({ ok: false, cost: 0, affected: [] });
    expect(again.result.issues.map((i) => i.code)).toEqual(['same_density', 'on_road']);
    expect(again.spent).toBe(0);
    expect(validateCommand(state, { type: 'setZoneDensity', rect: { x: 0, y: 20, w: 4, h: 4 }, density: 'low' })).toMatchObject({
      ok: false,
      issues: [{ code: 'nothing_to_do' }],
    });
  });

  it('changes a 2×2 only as a whole: a partial selection skips its tiles, the rest of the rect still changes', () => {
    const state = blankGame();
    const { world } = state;
    zoneAt(world, ZoneType.R, 'high', 10, 10, 4, 2);
    const big = stampBuilding(state, { x: 10, y: 10, w: 2, h: 2, stage: 3 });
    const footprint = footprintTiles(world, big);

    // Columns 11..13 cover the right half of the 2×2 and two empty columns.
    const partial: Command = { type: 'setZoneDensity', rect: { x: 11, y: 10, w: 3, h: 2 }, density: 'low' };
    const preview = validateCommand(state, partial);
    const { result, spent } = run(state, partial);
    expect(result).toEqual(preview);
    expect(result.issues).toEqual([{ code: 'partial_footprint', tiles: [idx(world, 11, 10), idx(world, 11, 11)] }]);
    expect(result.affected).toEqual([12, 13].flatMap((x) => [idx(world, x, 10)]).concat([12, 13].map((x) => idx(world, x, 11))));
    expect(spent).toBe(4 * PRICE.low);
    expect(footprint.map((i) => densityAt(world, i))).toEqual(['high', 'high', 'high', 'high']);

    // Only a partial selection: nothing changes, nothing is charged, the reason names the tiles.
    const only = run(state, { type: 'setZoneDensity', rect: { x: 10, y: 11, w: 2, h: 1 }, density: 'low' });
    expect(only.result).toMatchObject({ ok: false, cost: 0, affected: [], issues: [{ code: 'partial_footprint', tiles: [idx(world, 10, 11), idx(world, 11, 11)] }] });
    expect(only.spent).toBe(0);

    // A partial selection of a 2×2 already at the density is a free repeat, not an error.
    expect(validateCommand(state, { type: 'setZoneDensity', rect: { x: 10, y: 10, w: 1, h: 1 }, density: 'high' }).issues).toEqual([
      { code: 'same_density', tiles: [idx(world, 10, 10)] },
    ]);

    // The whole footprint: all four tiles change.
    const whole = run(state, { type: 'setZoneDensity', rect: { x: 10, y: 10, w: 2, h: 2 }, density: 'medium' });
    expect(whole.result).toMatchObject({ ok: true, cost: 4 * PRICE.medium, affected: footprint, issues: [] });
    expect(footprint.map((i) => densityAt(world, i))).toEqual(['medium', 'medium', 'medium', 'medium']);
    expect(state.buildingIndex.get(big.id)).toBe(big);
  });

  it('a 2×2 of mixed density selected whole is charged only for the tiles that change', () => {
    const state = blankGame();
    const { world } = state;
    zoneAt(world, ZoneType.C, 'high', 10, 10, 2, 2);
    zoneAt(world, ZoneType.C, 'low', 11, 11);
    const big = stampBuilding(state, { kind: 'C', x: 10, y: 10, w: 2, h: 2, stage: 3 });
    const { result, spent } = run(state, { type: 'setZoneDensity', rect: { x: 9, y: 9, w: 4, h: 4 }, density: 'low' });
    expect(result.issues).toEqual([{ code: 'same_density', tiles: [idx(world, 11, 11)] }]);
    expect(result.affected).toEqual([idx(world, 10, 10), idx(world, 11, 10), idx(world, 10, 11)]);
    expect(spent).toBe(3 * PRICE.low);
    expect(footprintTiles(world, big).every((i) => world.density[i] === DensityCode.low)).toBe(true);
  });

  it('keeps an active stage-3 building and a 2×2 with their residents and everything they hold', () => {
    const state = blankGame();
    const { world } = state;
    zoneAt(world, ZoneType.R, 'high', 10, 10, 3, 2);
    const tall = stampBuilding(state, { x: 12, y: 10, stage: 3, education: 61, health: 72, waste: 9, wasteRemainder: 450 });
    const big = stampBuilding(state, { x: 10, y: 10, w: 2, h: 2, stage: 3, waste: 31, wasteRemainder: 7 });
    const before = structuredClone([tall, big]);
    const residents = computeStats(state).population;
    expect(residents).toBeGreaterThan(0);
    const { result } = run(state, { type: 'setZoneDensity', rect: { x: 10, y: 10, w: 3, h: 2 }, density: 'low' });
    expect(result).toMatchObject({ ok: true, cost: 6 * PRICE.low });
    expect([state.buildingIndex.get(tall.id), state.buildingIndex.get(big.id)]).toEqual(before);
    expect(computeStats(state).population).toBe(residents);
  });

  it('validates the density and the rect, clips the rect and is rejected whole when unaffordable', () => {
    const state = blankGame();
    const { world } = state;
    zoneAt(world, ZoneType.R, 'low', 28, 20, 4, 1);
    for (const density of ['none', 'max', 2, undefined]) {
      const cmd = { type: 'setZoneDensity', rect: { x: 28, y: 20, w: 1, h: 1 }, density } as unknown as Command;
      expect(validateCommand(state, cmd)).toMatchObject({ ok: false, issues: [{ code: 'invalid_value' }] });
    }
    const noRect = { type: 'setZoneDensity', density: 'high' } as unknown as Command;
    expect(validateCommand(state, noRect)).toMatchObject({ ok: false, issues: [{ code: 'invalid_value' }] });
    expect(validateCommand(state, { type: 'setZoneDensity', rect: { x: 40, y: 0, w: 2, h: 2 }, density: 'high' })).toMatchObject({
      ok: false,
      issues: [{ code: 'out_of_bounds' }],
    });
    const clipped = validateCommand(state, { type: 'setZoneDensity', rect: { x: 30, y: 20, w: 5, h: 1 }, density: 'high' });
    expect(clipped).toMatchObject({ ok: true, cost: zoneChangeCost(state, 'high', [idx(world, 30, 20), idx(world, 31, 20)]), affected: [idx(world, 30, 20), idx(world, 31, 20)] });
    expect(clipped.issues).toEqual([{ code: 'out_of_bounds', detail: 'rect is clipped to the map' }]);

    state.economy.funds = 4 * PRICE.high - 1;
    const density = world.density.slice();
    const { result, spent } = run(state, { type: 'setZoneDensity', rect: { x: 28, y: 20, w: 4, h: 1 }, density: 'high' });
    expect(result).toMatchObject({ ok: false, cost: 4 * PRICE.high, issues: [{ code: 'insufficient_funds' }] });
    expect(spent).toBe(0);
    expect(densityChanged(density, world)).toEqual([]);
  });
});
