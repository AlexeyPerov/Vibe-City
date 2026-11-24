import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { operatingExpenses, upkeepAtFunding } from '../sim/finance.ts';
import { forecast } from '../sim/forecast.ts';
import { monthsToEmpty } from '../sim/diagnostics.ts';
import { decomposeLandfills } from '../sim/waste.ts';
import type { GameState } from '../state.ts';
import { DensityCode, RoadType, ZoneType } from '../types.ts';
import { landfillStoredAt } from '../world/waste-store.ts';
import { idx } from '../world/world.ts';
import type { Command, IssueCode } from './commands.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding } from './test-helpers.ts';
import { validateCommand } from './validate.ts';

const L = { ...BALANCE.sanitation.landfill, ...BALANCE.money.landfill };
const ROW = HIGHWAY_ROW + 2;

function codes(state: GameState, cmd: Command): IssueCode[] {
  return validateCommand(state, cmd).issues.map((i) => i.code);
}

/** Landfill on x 10..13 of `ROW` and the row below; the first two tiles hold waste, the rest are empty. */
function landfillTown(): { state: GameState; held: number; empty: number } {
  const state = blankGame({ funds: 100_000 });
  expect(run(state, { type: 'zoneLandfill', rect: { x: 10, y: ROW, w: 4, h: 2 } }).result.ok).toBe(true);
  const held = idx(state.world, 10, ROW);
  state.waste.landfill = [
    { tile: held, stored: 300, remainder: 0 },
    { tile: held + 1, stored: 1, remainder: 999 },
  ];
  return { state, held, empty: held + 2 };
}

describe('zoneLandfill (GAME_DESIGN proto-3 §13, proto-2 §5.3)', () => {
  it('zones empty land at the landfill price per tile: no density, trees cleared, not R/C/I', () => {
    const state = blankGame({ funds: 10_000 });
    const tree = idx(state.world, 3, ROW);
    state.world.tree[tree] = 2;
    const { result, spent, ctx } = run(state, { type: 'zoneLandfill', rect: { x: 2, y: ROW, w: 3, h: 2 } });
    expect(result).toMatchObject({ ok: true, cost: 6 * L.zoneCost });
    expect(spent).toBe(6 * L.zoneCost);
    for (const i of result.affected) {
      expect(state.world.zone[i]).toBe(ZoneType.Landfill);
      expect(state.world.density[i]).toBe(DensityCode.none);
    }
    expect(state.world.tree[tree]).toBe(0);
    expect([...ctx.changes.dirty.tiles.waste].sort((a, b) => a - b)).toEqual(result.affected);
    expect(state.economy.ledger.capitalOutflows).toBe(6 * L.zoneCost);
  });

  it('skips roads, buildings and landfill; rezones empty R/C/I; tiles left out of a 2×2 block; nothing to do is refused', () => {
    const state = blankGame({ funds: 10_000 });
    const mid = HIGHWAY_ROW + 1;
    run(state, { type: 'zone', rect: { x: 2, y: mid, w: 1, h: 1 }, zone: 'R' });
    expect(run(state, { type: 'zoneLandfill', rect: { x: 2, y: ROW, w: 2, h: 2 } }).result.ok).toBe(true);
    stampBuilding(state, { x: 5, y: ROW });
    // Rows 4 (highway), 5 and 6 of x 2..5: (5, 5) has no 2×2 left once the house at (5, 6) is skipped.
    const { result } = run(state, { type: 'zoneLandfill', rect: { x: 2, y: HIGHWAY_ROW, w: 4, h: 3 } });
    expect(result.ok).toBe(true);
    expect(result.issues.map((i) => i.code).sort()).toEqual(['landfill_block', 'occupied', 'on_road', 'same_zone']);
    expect(result.issues.find((i) => i.code === 'landfill_block')?.tiles).toEqual([idx(state.world, 5, mid)]);
    expect(result.affected).toEqual([idx(state.world, 2, mid), idx(state.world, 3, mid), idx(state.world, 4, mid), idx(state.world, 4, ROW)]);
    expect(state.world.zone[idx(state.world, 2, mid)]).toBe(ZoneType.Landfill);
    expect(state.world.density[idx(state.world, 2, mid)]).toBe(DensityCode.none);
    expect(state.world.zone[idx(state.world, 5, mid)]).toBe(ZoneType.None);
    expect(codes(state, { type: 'zoneLandfill', rect: { x: 2, y: ROW, w: 1, h: 1 } })).toEqual(['same_zone']);
    expect(validateCommand(state, { type: 'zoneLandfill', rect: { x: 40, y: 0, w: 1, h: 1 } }).issues[0]?.code).toBe('out_of_bounds');
    const poor = blankGame({ funds: 10 });
    expect(codes(poor, { type: 'zoneLandfill', rect: { x: 2, y: ROW, w: 2, h: 2 } })).toEqual(['insufficient_funds']);
  });

  it('a landfill goes in blocks of at least 2×2 (BALANCE §16 P): a narrower one is refused with the reason', () => {
    const state = blankGame({ funds: 10_000 });
    for (const rect of [
      { x: 10, y: ROW, w: 1, h: 1 },
      { x: 10, y: ROW, w: 3, h: 1 },
      { x: 10, y: ROW, w: 1, h: 4 },
    ]) {
      const r = validateCommand(state, { type: 'zoneLandfill', rect });
      expect(r.ok, JSON.stringify(rect)).toBe(false);
      expect(r.issues.map((i) => i.code)).toEqual(['landfill_block']);
      expect(r.issues[0]!.tiles).toHaveLength(rect.w * rect.h);
    }
    expect(run(state, { type: 'zoneLandfill', rect: { x: 10, y: ROW, w: 2, h: 2 } }).result.ok).toBe(true);
    // A strip one tile wide along a block makes 2×2 squares with it: allowed; one tile off its corner is not.
    expect(validateCommand(state, { type: 'zoneLandfill', rect: { x: 12, y: ROW, w: 1, h: 2 } }).ok).toBe(true);
    expect(codes(state, { type: 'zoneLandfill', rect: { x: 12, y: ROW + 2, w: 1, h: 1 } })).toEqual(['landfill_block']);
    // A 3×2 is two overlapping 2×2 squares; a house in its middle leaves no square at all.
    const l = validateCommand(state, { type: 'zoneLandfill', rect: { x: 20, y: ROW, w: 3, h: 2 } });
    expect(l.ok).toBe(true);
    expect(l.affected).toHaveLength(6);
    stampBuilding(state, { x: 21, y: ROW + 1 });
    const cut = validateCommand(state, { type: 'zoneLandfill', rect: { x: 20, y: ROW, w: 3, h: 2 } });
    expect(cut.ok).toBe(false);
    expect(cut.issues.map((i) => i.code).sort()).toEqual(['landfill_block', 'occupied']);
  });

  it('upkeep per landfill tile on the waste line, scaled by waste funding, in the forecast too', () => {
    const state = blankGame({ funds: 100_000 });
    run(state, { type: 'zoneLandfill', rect: { x: 2, y: ROW, w: 5, h: 2 } });
    expect(operatingExpenses(state).waste).toBe(10 * L.upkeepPerTile);
    run(state, { type: 'setFunding', department: 'waste', level: 0 });
    expect(operatingExpenses(state).waste).toBe(upkeepAtFunding(10 * L.upkeepPerTile, 0));
    expect(forecast(state).months[0]!.operatingExpenses).toBe(operatingExpenses(state).waste);
  });
});

describe('a landfill holding waste is untouchable (A15)', () => {
  it('no dezone, rezone, road, building or bulldozing on a held tile; empty tiles of the same rect still go', () => {
    const { state, held, empty } = landfillTown();
    const at = { x: 10, y: ROW, w: 1, h: 1 };
    const all = { x: 10, y: ROW, w: 4, h: 1 };
    expect(codes(state, { type: 'dezone', rect: at })).toEqual(['landfill_not_empty']);
    expect(codes(state, { type: 'zone', rect: at, zone: 'R' })).toEqual(['landfill_not_empty']);
    expect(codes(state, { type: 'setZoneDensity', rect: at, density: 'high' })).toEqual(['special_zone']);
    expect(codes(state, { type: 'buildRoad', path: [{ x: 10, y: ROW }] })).toEqual(['landfill_not_empty']);
    expect(codes(state, { type: 'placeBuilding', kind: 'water_pump', x: 10, y: ROW })).toEqual(['landfill_not_empty']);
    expect(codes(state, { type: 'placeBuilding', kind: 'park', x: 10, y: ROW })).toEqual(['landfill_not_empty']);
    expect(codes(state, { type: 'placeBuilding', kind: 'coal_plant', x: 11, y: ROW - 1 })).toEqual(['landfill_not_empty']);
    expect(codes(state, { type: 'bulldoze', rect: at })).toEqual(['landfill_not_empty']);
    expect(codes(state, { type: 'debugSpawnBuilding', kind: 'R', x: 10, y: ROW })).toEqual(['landfill_not_empty']);
    // The almost decomposed tile still holds a unit.
    expect(codes(state, { type: 'dezone', rect: { ...at, x: 11 } })).toEqual(['landfill_not_empty']);

    const { result } = run(state, { type: 'dezone', rect: all });
    expect(result.ok).toBe(true);
    expect(result.affected).toEqual([empty, empty + 1]);
    expect(run(state, { type: 'dezone', rect: { x: 10, y: ROW + 1, w: 4, h: 1 } }).result.affected).toHaveLength(4);
    expect(state.world.zone[held]).toBe(ZoneType.Landfill);
    expect(state.world.zone[empty]).toBe(ZoneType.None);
    expect(landfillStoredAt(state.waste, held)).toBe(300);
  });

  it('an empty landfill tile is freed like any zone: dezone, road, utilities and civic buildings take it', () => {
    const { state, empty } = landfillTown();
    expect(codes(state, { type: 'zone', rect: { x: 12, y: ROW, w: 1, h: 1 }, zone: 'C' })).toEqual(['special_zone']);
    // P2-D53: a placement clears an empty landfill tile like a zoned lot, never one that holds waste.
    expect(codes(state, { type: 'placeBuilding', kind: 'primary_school', x: 11, y: ROW })).toEqual(['landfill_not_empty']);
    expect(codes(state, { type: 'placeBuilding', kind: 'primary_school', x: 11, y: ROW, replace: true })).toEqual(['landfill_not_empty']);
    const civic = blankGame({ funds: 100_000 });
    run(civic, { type: 'zoneLandfill', rect: { x: 12, y: ROW, w: 2, h: 2 } });
    expect(run(civic, { type: 'placeBuilding', kind: 'primary_school', x: 12, y: ROW }).result.ok).toBe(true);
    expect(civic.world.zone[idx(civic.world, 12, ROW)]).toBe(ZoneType.None);
    expect(civic.world.zone[idx(civic.world, 13, ROW)]).toBe(ZoneType.None);
    expect(run(state, { type: 'buildRoad', path: [{ x: 12, y: ROW }] }).result.ok).toBe(true);
    expect(state.world.zone[empty]).toBe(ZoneType.None);
    expect(state.world.road[empty]).toBe(RoadType.Road);
    expect(run(state, { type: 'placeBuilding', kind: 'water_pump', x: 13, y: ROW }).result.ok).toBe(true);
    expect(state.world.zone[empty + 1]).toBe(ZoneType.None);
  });

  it('once intake stops and the contents decompose, dezoning is allowed and the upkeep goes', () => {
    const { state, held } = landfillTown();
    run(state, { type: 'setFunding', department: 'waste', level: 0 });
    let months = 0;
    while (state.waste.landfill.length > 0) {
      expect(codes(state, { type: 'dezone', rect: { x: 10, y: ROW, w: 2, h: 1 } })).toContain('landfill_not_empty');
      decomposeLandfills(state);
      months += 1;
    }
    // 300 units at 7 %, at most 15 a month (P3-09: no floor any more): about ten years.
    expect(months).toBe(monthsToEmpty(300, 0));
    expect(months).toBeGreaterThan(72);
    const { result } = run(state, { type: 'dezone', rect: { x: 10, y: ROW, w: 4, h: 2 } });
    expect(result.affected).toHaveLength(8);
    expect(result.affected.slice(0, 4)).toEqual([held, held + 1, held + 2, held + 3]);
    expect(operatingExpenses(state).waste).toBe(0);
  });
});
