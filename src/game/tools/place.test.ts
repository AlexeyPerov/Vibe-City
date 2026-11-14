import { describe, expect, it } from 'vitest';
import { placeableSpec } from '../../core/config/civic.ts';
import { demolitionCost } from '../../core/rules/cmd-bulldoze.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding } from '../../core/rules/test-helpers.ts';
import { validateCommand } from '../../core/rules/validate.ts';
import { placementOutlook, reachRect } from '../../core/sim/placement.ts';
import { ZoneType } from '../../core/types.ts';
import { PLACED_KIND } from './place.ts';
import { describePreview, previewTiles } from './preview-model.ts';
import { TOOLS } from './registry.ts';
import type { ToolGesture, ToolId } from './types.ts';

const at = (x: number, y: number, shift = false): ToolGesture => ({ start: { x, y }, end: { x, y }, shift, dragging: false });
const NEAR = HIGHWAY_ROW + 1;

function previewOf(state: ReturnType<typeof blankGame>, id: ToolId, x: number, y: number, shift = false) {
  const tool = TOOLS[id];
  const target = tool.target(state, at(x, y, shift));
  const withCmd = { ...target, cmd: target.cmd! };
  const result = validateCommand(state, withCmd.cmd);
  return describePreview(state.world, id, 'hover', withCmd, result, tool.inform?.(state, withCmd, result) ?? null);
}

const CIVIC_TOOLS = Object.entries(PLACED_KIND).filter(([id]) => id !== 'place-power' && id !== 'place-water') as [ToolId, NonNullable<(typeof PLACED_KIND)[ToolId]>][];

describe('civic placement tools (P2-09)', () => {
  it('every civic kind: the catalog footprint at the cursor, the reach frame, and the release charges the previewed price', () => {
    expect(CIVIC_TOOLS).toHaveLength(8);
    for (const [id, kind] of CIVIC_TOOLS) {
      const state = blankGame({ funds: 100_000 });
      const spec = placeableSpec(kind);
      const p = previewOf(state, id, 10, NEAR);
      expect(p.cmd).toEqual({ type: 'placeBuilding', kind, x: 10, y: NEAR });
      expect(p.outline).toEqual({ x: 10, y: NEAR, w: spec.w, h: spec.h });
      expect(p.okTiles).toHaveLength(spec.w * spec.h);
      expect(p.result.cost).toBe(spec.cost);
      expect(p.reach).toEqual(reachRect(kind, 10, NEAR, 32, 32));
      expect(previewTiles(state.world, p).area).toEqual(p.reach);
      expect(p.info).toEqual({ type: 'placement', outlook: placementOutlook(state, kind, 10, NEAR) });
      const { result, spent } = run(state, p.cmd);
      expect(result.ok, id).toBe(true);
      expect(spent, id).toBe(p.result.cost);
      expect(state.buildings.at(-1)).toMatchObject({ kind, x: 10, y: NEAR, state: 'construction' });
    }
  });

  it('warns before buying what will not work, without blocking: no road, power or water, no funding', () => {
    const state = blankGame({ funds: 100_000 });
    expect(previewOf(state, 'place-hospital', 10, NEAR)).toMatchObject({ severity: 'ok', warnings: ['no_power', 'no_water'] });
    expect(previewOf(state, 'place-school', 10, 20)).toMatchObject({ severity: 'ok', warnings: ['no_road', 'no_power', 'no_water'] });
    expect(previewOf(state, 'place-park', 10, NEAR)).toMatchObject({ severity: 'ok', warnings: [] });
    state.economy.funding.parks = 0;
    expect(previewOf(state, 'place-plaza', 10, NEAR)).toMatchObject({ severity: 'ok', warnings: ['unfunded'] });
  });

  it('zoned land and an empty landfill are cleared by the placement; a road refuses it with the core reason', () => {
    const state = blankGame({ funds: 100_000 });
    run(state, { type: 'zone', rect: { x: 10, y: NEAR, w: 1, h: 1 }, zone: 'R' });
    const zoned = previewOf(state, 'place-police', 10, NEAR);
    expect(zoned).toMatchObject({ severity: 'ok', issue: null, warnings: ['no_power', 'no_water'], demolishTiles: [] });
    expect(zoned.okTiles).toHaveLength(4);
    expect(zoned.info?.type === 'placement' && zoned.info.outlook.clearance).toMatchObject({ lots: 1, landfill: 0, buildings: [] });
    expect(previewOf(state, 'place-police', 10, HIGHWAY_ROW)).toMatchObject({ severity: 'blocked', issue: 'occupied', warnings: [] });
    run(state, { type: 'zoneLandfill', rect: { x: 20, y: NEAR, w: 1, h: 1 } });
    expect(state.world.zone[NEAR * 32 + 20]).toBe(ZoneType.Landfill);
    const park = previewOf(state, 'place-park', 20, NEAR);
    expect(park).toMatchObject({ severity: 'ok', issue: null });
    expect(park.info?.type === 'placement' && park.info.outlook.clearance).toMatchObject({ lots: 0, landfill: 1 });
    // Off the map: out of bounds, no outlook.
    expect(previewOf(state, 'place-school', 31, NEAR)).toMatchObject({ issue: 'out_of_bounds', info: null, warnings: [] });
  });

  it('houses in the way: red with the reason; with Shift the replace command, demolition tiles and the total price', () => {
    const state = blankGame({ funds: 100_000 });
    const { world } = state;
    run(state, { type: 'zone', rect: { x: 10, y: NEAR, w: 4, h: 2 }, zone: 'R', density: 'high' });
    stampBuilding(state, { x: 10, y: NEAR });
    const big = stampBuilding(state, { x: 12, y: NEAR, w: 2, h: 2, level: 3 });
    const footprint = [NEAR * 32 + 11, NEAR * 32 + 12, (NEAR + 1) * 32 + 11, (NEAR + 1) * 32 + 12];
    const demolished = [NEAR * 32 + 12, NEAR * 32 + 13, (NEAR + 1) * 32 + 12, (NEAR + 1) * 32 + 13];
    const spec = placeableSpec('fire_station');

    const plain = previewOf(state, 'place-fire', 11, NEAR);
    expect(plain.cmd).toEqual({ type: 'placeBuilding', kind: 'fire_station', x: 11, y: NEAR });
    expect(plain).toMatchObject({ severity: 'blocked', issue: 'buildings_in_way', okTiles: [], demolishTiles: [] });
    expect(plain.badTiles).toEqual([NEAR * 32 + 12, (NEAR + 1) * 32 + 12]);
    const clearance = plain.info?.type === 'placement' ? plain.info.outlook.clearance : null;
    expect(clearance).toMatchObject({ buildings: [big.id], demolition: demolitionCost(big), lots: 2 });

    const replace = previewOf(state, 'place-fire', 11, NEAR, true);
    expect(replace.cmd).toEqual({ type: 'placeBuilding', kind: 'fire_station', x: 11, y: NEAR, replace: true });
    expect(replace).toMatchObject({ severity: 'ok', issue: null, badTiles: [] });
    expect(replace.result.cost).toBe(spec.cost + demolitionCost(big));
    expect(replace.result.affected).toEqual([...footprint, NEAR * 32 + 13, (NEAR + 1) * 32 + 13]);
    expect(replace.demolishTiles).toEqual(demolished);
    expect(replace.okTiles).toEqual([NEAR * 32 + 11, (NEAR + 1) * 32 + 11]);
    expect(previewTiles(world, replace).demolish).toEqual(demolished);
    const { result, spent } = run(state, replace.cmd);
    expect(result.ok).toBe(true);
    expect(spent).toBe(replace.result.cost);
    expect(state.buildingIndex.has(big.id)).toBe(false);
  });

  it('with Shift but short of the total: blocked and named, every tile it would change red, nothing magenta', () => {
    const state = blankGame({ funds: 100_000 });
    run(state, { type: 'zone', rect: { x: 10, y: NEAR, w: 1, h: 1 }, zone: 'R' });
    stampBuilding(state, { x: 10, y: NEAR, level: 3 });
    state.economy.funds = placeableSpec('park').cost; // the park alone, not its demolition
    const p = previewOf(state, 'place-park', 10, NEAR, true);
    expect(p).toMatchObject({ severity: 'blocked', issue: 'insufficient_funds', okTiles: [], demolishTiles: [] });
    expect(p.result.cost).toBe(placeableSpec('park').cost + 30);
    expect(p.badTiles).toEqual([NEAR * 32 + 10]);
  });

  it('not enough money: blocked and named, but the warnings still show what it would lack', () => {
    const state = blankGame({ funds: 1000 });
    const p = previewOf(state, 'place-hospital', 10, NEAR);
    expect(p).toMatchObject({ severity: 'blocked', issue: 'insufficient_funds', warnings: ['no_power', 'no_water'] });
    expect(p.okTiles).toEqual([]);
    expect(p.badTiles).toHaveLength(4);
    expect(run(state, p.cmd).spent).toBe(0);
    expect(state.buildings).toHaveLength(0);
  });
});
