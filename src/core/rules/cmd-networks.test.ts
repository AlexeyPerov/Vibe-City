import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { operatingExpenses } from '../sim/finance.ts';
import { RoadType, ZoneType } from '../types.ts';
import { idx, PowerLineCode } from '../world/world.ts';
import { validateCommand } from './validate.ts';
import { captureUndo, finishUndo } from './cmd-undo.ts';
import type { Command, UndoRecord } from './commands.ts';
import { blankGame, HIGHWAY_ROW, run, stampPlaceable } from './test-helpers.ts';

const LINE = BALANCE.networks.powerLine;
const row = (y: number, x0: number, x1: number) => Array.from({ length: x1 - x0 + 1 }, (_, k) => ({ x: x0 + k, y }));
const lineAt = (state: ReturnType<typeof blankGame>, x: number, y: number): number => state.world.powerLine[idx(state.world, x, y)] ?? -1;

/** Applies `cmd` with its undo record, as the session does. */
function runRecorded(state: ReturnType<typeof blankGame>, cmd: Command): { record: UndoRecord; spent: number } {
  const validation = validateCommand(state, cmd);
  expect(validation.ok).toBe(true);
  const record = captureUndo(state, cmd, validation)!;
  const { spent } = run(state, cmd);
  finishUndo(state, record);
  return { record, spent };
}

describe('buildPowerLine (P4-01, DECISIONS P4-D05)', () => {
  it('lays a line on bare land and trees at 2 a tile; roads, zones, buildings and lines on the path are skipped for free', () => {
    const state = blankGame();
    const { world } = state;
    world.tree[idx(world, 3, 10)] = 2;
    run(state, { type: 'buildRoad', path: Array.from({ length: 8 }, (_, k) => ({ x: 5, y: HIGHWAY_ROW + 1 + k })) });
    run(state, { type: 'zone', zone: 'R', rect: { x: 7, y: 10, w: 1, h: 1 } });
    stampPlaceable(state, 'wind_turbine', 9, 10); // 2×1: (9..10, 10)
    const cmd: Command = { type: 'buildPowerLine', path: row(10, 2, 11) };
    const preview = validateCommand(state, cmd);
    // 10 tiles: the road (5), the zone (7) and the turbine (9, 10) are skipped.
    expect(preview).toMatchObject({ ok: true, cost: 6 * LINE.cost, issues: [] });
    expect(preview.affected).toEqual([2, 3, 4, 6, 8, 11].map((x) => idx(world, x, 10)));
    const { result, spent, ctx } = run(state, cmd);
    expect(spent).toBe(preview.cost); // the preview is what is charged
    expect(result.affected).toEqual(preview.affected);
    for (const x of [2, 3, 4, 6, 8, 11]) expect(lineAt(state, x, 10), `${x}`).toBe(PowerLineCode.Line);
    for (const x of [5, 7, 9, 10]) expect(lineAt(state, x, 10), `${x}`).toBe(PowerLineCode.None);
    expect(world.tree[idx(world, 3, 10)]).toBe(0); // the tree goes for free
    expect(ctx.changes.dirty.tiles.networks.has(idx(world, 2, 10))).toBe(true);
    expect(ctx.changes.dirty.tiles.decor.has(idx(world, 3, 10))).toBe(true);
    // Again over the same path: only skips — nothing to do.
    expect(validateCommand(state, cmd)).toMatchObject({ ok: false, issues: [{ code: 'nothing_to_do' }] });
  });

  it('refuses a malformed path and marks landfill on the way; the rest of the path still goes', () => {
    const state = blankGame();
    expect(validateCommand(state, { type: 'buildPowerLine', path: [] })).toMatchObject({ ok: false, issues: [{ code: 'invalid_value' }] });
    expect(validateCommand(state, { type: 'buildPowerLine', path: [{ x: 1, y: 10 }, { x: 3, y: 10 }] })).toMatchObject({ ok: false });
    expect(run(state, { type: 'zoneLandfill', rect: { x: 4, y: 10, w: 2, h: 2 } }).result.ok).toBe(true);
    const r = validateCommand(state, { type: 'buildPowerLine', path: row(10, 2, 7) });
    expect(r.ok).toBe(true);
    expect(r.affected).toHaveLength(4);
    expect(r.issues).toEqual([{ code: 'special_zone', tiles: [idx(state.world, 4, 10), idx(state.world, 5, 10)] }]);
    // Off the map: noted, the rest goes.
    expect(validateCommand(state, { type: 'buildPowerLine', path: [{ x: -1, y: 10 }, { x: 0, y: 10 }] })).toMatchObject({
      ok: true,
      issues: [{ code: 'out_of_bounds' }],
    });
  });

  it('bulldozing takes a line tile at 5; a zone or a road over a line takes it without a refund; a building is refused', () => {
    const state = blankGame();
    run(state, { type: 'buildPowerLine', path: row(12, 2, 9) });
    const { spent, result } = run(state, { type: 'bulldoze', rect: { x: 2, y: 12, w: 2, h: 1 } });
    expect(result.affected).toHaveLength(2);
    expect(spent).toBe(2 * LINE.demolish);
    expect(lineAt(state, 2, 12)).toBe(PowerLineCode.None);
    // Zoning: the zone carries the power, the line is gone, the zone's own price only.
    const zoned = run(state, { type: 'zone', zone: 'C', rect: { x: 4, y: 12, w: 2, h: 1 } });
    expect(zoned.spent).toBe(2 * BALANCE.money.zoneCost.low);
    expect(lineAt(state, 4, 12)).toBe(PowerLineCode.None);
    expect(state.world.zone[idx(state.world, 4, 12)]).toBe(ZoneType.C);
    // A road through it.
    run(state, { type: 'buildRoad', path: [{ x: 6, y: 12 }] });
    expect(lineAt(state, 6, 12)).toBe(PowerLineCode.None);
    expect(state.world.road[idx(state.world, 6, 12)]).toBe(RoadType.Road);
    // A building on a line tile: refused with its reason, nothing changes.
    const placed = validateCommand(state, { type: 'placeBuilding', kind: 'police_post', x: 8, y: 12 });
    expect(placed).toMatchObject({ ok: false, issues: [{ code: 'power_line', tiles: [idx(state.world, 8, 12)] }] });
    // Every state passes the strict check: a line never under a zone, road or building.
    expect(lineAt(state, 7, 12)).toBe(PowerLineCode.Line);
  });

  it('undo takes the line back with its price; undoing a zoning or a road over a line brings the line back', () => {
    const state = blankGame();
    const funds = state.economy.funds;
    const laid = runRecorded(state, { type: 'buildPowerLine', path: row(14, 2, 7) });
    expect(laid.spent).toBe(6 * LINE.cost);
    expect(run(state, { type: 'undo', action: laid.record }).result).toMatchObject({ ok: true, refund: 6 * LINE.cost });
    expect(state.economy.funds).toBe(funds);
    for (let x = 2; x <= 7; x++) expect(lineAt(state, x, 14)).toBe(PowerLineCode.None);

    run(state, { type: 'buildPowerLine', path: row(14, 2, 7) });
    const zoned = runRecorded(state, { type: 'zone', zone: 'R', rect: { x: 3, y: 14, w: 2, h: 1 } });
    expect(lineAt(state, 3, 14)).toBe(PowerLineCode.None);
    expect(run(state, { type: 'undo', action: zoned.record }).result.ok).toBe(true);
    expect([lineAt(state, 3, 14), lineAt(state, 4, 14)]).toEqual([PowerLineCode.Line, PowerLineCode.Line]);
    expect(state.world.zone[idx(state.world, 3, 14)]).toBe(ZoneType.None);
    const paved = runRecorded(state, { type: 'buildRoad', path: [{ x: 6, y: 14 }] });
    expect(run(state, { type: 'undo', action: paved.record }).result.ok).toBe(true);
    expect(lineAt(state, 6, 14)).toBe(PowerLineCode.Line);
    expect(state.world.road[idx(state.world, 6, 14)]).toBe(RoadType.None);
  });

  it('an undo is refused once the line changed or a building came within 4 tiles of it', () => {
    const state = blankGame();
    const laid = runRecorded(state, { type: 'buildPowerLine', path: row(16, 2, 7) });
    run(state, { type: 'bulldoze', rect: { x: 4, y: 16, w: 1, h: 1 } });
    expect(validateCommand(state, { type: 'undo', action: laid.record })).toMatchObject({ ok: false, issues: [{ code: 'undo_changed' }] });

    const other = runRecorded(state, { type: 'buildPowerLine', path: row(24, 2, 7) });
    stampPlaceable(state, 'police_post', 11, 24); // 4 tiles from (7, 24)
    expect(validateCommand(state, { type: 'undo', action: other.record })).toMatchObject({ ok: false, issues: [{ code: 'undo_built' }] });
  });

  it('the power line of the budget: 0.10 a tile × the power level, rounded once a month', () => {
    const state = blankGame();
    run(state, { type: 'buildPowerLine', path: row(10, 0, 29) });
    run(state, { type: 'buildPowerLine', path: row(12, 0, 29) });
    // 60 tiles × 0.10 = 6 a month at 100 %; 3 at 50 %.
    expect(operatingExpenses(state).power).toBe(6);
    run(state, { type: 'setFunding', department: 'power', level: 50 });
    expect(operatingExpenses(state).power).toBe(3);
  });
});
