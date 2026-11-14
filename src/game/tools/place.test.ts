import { describe, expect, it } from 'vitest';
import { placeableSpec } from '../../core/config/civic.ts';
import { blankGame, HIGHWAY_ROW, run } from '../../core/rules/test-helpers.ts';
import { validateCommand } from '../../core/rules/validate.ts';
import { placementOutlook, reachRect } from '../../core/sim/placement.ts';
import { ZoneType } from '../../core/types.ts';
import { PLACED_KIND } from './place.ts';
import { describePreview, previewTiles } from './preview-model.ts';
import { TOOLS } from './registry.ts';
import type { ToolGesture, ToolId } from './types.ts';

const at = (x: number, y: number): ToolGesture => ({ start: { x, y }, end: { x, y }, shift: false, dragging: false });
const NEAR = HIGHWAY_ROW + 1;

function previewOf(state: ReturnType<typeof blankGame>, id: ToolId, x: number, y: number) {
  const tool = TOOLS[id];
  const target = tool.target(state, at(x, y));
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

  it('zoned land, a road and landfill refuse civic buildings with the core reasons; warnings only for what would be built', () => {
    const state = blankGame({ funds: 100_000 });
    run(state, { type: 'zone', rect: { x: 10, y: NEAR, w: 1, h: 1 }, zone: 'R' });
    expect(previewOf(state, 'place-police', 10, NEAR)).toMatchObject({ severity: 'blocked', issue: 'zoned', warnings: [] });
    expect(previewOf(state, 'place-police', 10, HIGHWAY_ROW)).toMatchObject({ severity: 'blocked', issue: 'occupied' });
    run(state, { type: 'zoneLandfill', rect: { x: 20, y: NEAR, w: 1, h: 1 } });
    expect(state.world.zone[NEAR * 32 + 20]).toBe(ZoneType.Landfill);
    expect(previewOf(state, 'place-park', 20, NEAR)).toMatchObject({ severity: 'blocked', issue: 'special_zone' });
    // Off the map: out of bounds, no outlook.
    expect(previewOf(state, 'place-school', 31, NEAR)).toMatchObject({ issue: 'out_of_bounds', info: null, warnings: [] });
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
