import { describe, expect, it } from 'vitest';
import { BALANCE } from '../../core/config/balance.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding } from '../../core/rules/test-helpers.ts';
import { validateCommand } from '../../core/rules/validate.ts';
import { industryHarm } from '../../core/sim/placement-effects.ts';
import { zoneOutlook } from '../../core/sim/placement.ts';
import type { GameState } from '../../core/state.ts';
import { ZoneType } from '../../core/types.ts';
import { describePreview, previewTiles } from './preview-model.ts';
import { TOOLS } from './registry.ts';
import type { ToolGesture, ToolId, ToolOptions } from './types.ts';

const W = 32;
const at = (x: number, y: number): number => y * W + x;
const R = BALANCE.roads.accessRadius;
const LOW = BALANCE.money.zoneCost.low;

const drag = (sx: number, sy: number, ex: number, ey: number): ToolGesture => ({
  start: { x: sx, y: sy },
  end: { x: ex, y: ey },
  shift: false,
  dragging: true,
});

function preview(state: GameState, id: ToolId, g: ToolGesture, options: ToolOptions = { zoneDensity: 'low', underground: false }) {
  const tool = TOOLS[id];
  const target = tool.target(state, g, options);
  const withCmd = { ...target, cmd: target.cmd! };
  const result = validateCommand(state, withCmd.cmd);
  return describePreview(state.world, id, 'drag', withCmd, result, tool.inform?.(state, withCmd, result) ?? null);
}

/** Builds a road down column x from y0 to y1 (every tile of the path). */
function roadDown(state: GameState, x: number, y0: number, y1: number): void {
  const path = Array.from({ length: y1 - y0 + 1 }, (_, k) => ({ x, y: y0 + k }));
  expect(run(state, { type: 'buildRoad', path }).result.ok).toBe(true);
}

describe('zone tools: lots beyond road reach (UX review, High 2)', () => {
  it('R, C and I: lots out of reach of the highway are amber, the rest green; the release zones and charges all of them', () => {
    for (const id of ['zone-r', 'zone-c', 'zone-i'] as const) {
      const state = blankGame({ funds: 10_000 });
      // Three columns from right below the highway to two rows past the radius.
      const p = preview(state, id, drag(10, HIGHWAY_ROW + 1, 12, HIGHWAY_ROW + R + 2));
      const far = [R + 1, R + 2].flatMap((dy) => [10, 11, 12].map((x) => at(x, HIGHWAY_ROW + dy)));
      expect(p.warnTiles, id).toEqual(far);
      expect(p.okTiles, id).toHaveLength(3 * R);
      expect(p.okTiles.some((i) => far.includes(i)), id).toBe(false);
      expect(p).toMatchObject({ severity: 'ok', issue: null, reasons: [] }); // allowed: a warning, not a refusal
      const harm = id === 'zone-i' ? industryHarm(state, p.result.affected) : null;
      expect(p.info).toEqual({ type: 'zone', outlook: zoneOutlook(state, p.result.affected), harm });
      expect(p.info).toMatchObject({ outlook: { tiles: 3 * (R + 2), unconnected: 0 } });
      expect(previewTiles(state.world, p)).toMatchObject({ ok: p.okTiles, warn: far, bad: [] });
      // Charged for every lot, the amber ones too, as before.
      expect(p.result.cost).toBe(3 * (R + 2) * LOW);
      const { spent } = run(state, p.cmd);
      expect(spent, id).toBe(p.result.cost);
      const zone = { 'zone-r': ZoneType.R, 'zone-c': ZoneType.C, 'zone-i': ZoneType.I }[id];
      for (const i of [...p.okTiles, ...p.warnTiles]) expect(state.world.zone[i], id).toBe(zone);
    }
  });

  it('next to a connected road nothing is amber; a road in reach but not connected is told apart', () => {
    const state = blankGame({ funds: 10_000 });
    roadDown(state, 20, HIGHWAY_ROW + 1, HIGHWAY_ROW + 10); // connected
    const near = preview(state, 'zone-r', drag(21, HIGHWAY_ROW + 6, 23, HIGHWAY_ROW + 9));
    expect(near.warnTiles).toEqual([]);
    expect(near.okTiles).toHaveLength(12);
    expect(near.info).toMatchObject({ type: 'zone', outlook: { offNetwork: [], unconnected: 0 } });

    roadDown(state, 6, 20, 24); // a piece of road on its own
    const p = preview(state, 'zone-c', drag(7, 21, 12, 22)); // x 7..12: within the radius up to x 9
    expect(p.warnTiles).toHaveLength(12);
    expect(p.okTiles).toEqual([]);
    expect(p.info).toMatchObject({ type: 'zone', outlook: { unconnected: 2 * R } });
  });

  it('red wins: rezoning a road is red, over the money everything is red and nothing amber; the figures stay', () => {
    const state = blankGame({ funds: 10_000 });
    const partial = preview(state, 'zone-i', drag(3, HIGHWAY_ROW, 3, HIGHWAY_ROW + R + 1));
    expect(partial.badTiles).toEqual([at(3, HIGHWAY_ROW)]);
    expect(partial.warnTiles).toEqual([at(3, HIGHWAY_ROW + R + 1)]);
    expect(partial.okTiles).toHaveLength(R);
    expect(partial.severity).toBe('partial');

    const poor = blankGame({ funds: 10 });
    const refused = preview(poor, 'zone-r', drag(0, 20, 9, 25));
    expect(refused.issue).toBe('insufficient_funds');
    expect(refused.warnTiles).toEqual([]);
    expect(refused.okTiles).toEqual([]);
    expect(refused.badTiles).toHaveLength(60);
    // The tooltip can still say which lots would idle, like the landfill tool does.
    expect(refused.info).toMatchObject({ type: 'zone', outlook: { tiles: 60 } });
    expect(refused.info?.type === 'zone' && refused.info.outlook.offNetwork).toHaveLength(60);
  });

  it('nothing to zone: no figures, no amber', () => {
    const state = blankGame({ funds: 10_000 });
    run(state, { type: 'zone', zone: 'R', rect: { x: 0, y: 20, w: 2, h: 2 }, density: 'low' });
    const again = preview(state, 'zone-r', drag(0, 20, 1, 21));
    expect(again).toMatchObject({ severity: 'idle', warnTiles: [], okTiles: [], info: null });
  });
});

describe('industrial zoning: the pollution of its industry (UX review, Medium 2, P2-D55)', () => {
  it('next to homes: the footprint of the stage its density allows and the homes it reaches; R and C zoning pollute nothing', () => {
    const state = blankGame({ funds: 10_000 });
    run(state, { type: 'zone', zone: 'R', rect: { x: 2, y: HIGHWAY_ROW + 1, w: 6, h: 2 }, density: 'low' });
    for (const x of [2, 4, 6]) stampBuilding(state, { x, y: HIGHWAY_ROW + 1 });
    // High density: stage-3 industry (SC4 air 8 / 8, P3-08); stage 1 (2 / 4) would cost the homes under a point.
    const p = preview(state, 'zone-i', drag(9, HIGHWAY_ROW + 1, 11, HIGHWAY_ROW + 2), { zoneDensity: 'high', underground: false });
    const harm = p.info?.type === 'zone' ? p.info.harm : null;
    expect(harm).toEqual(industryHarm(state, p.result.affected, 'high'));
    expect(harm!.stage).toBe(3);
    expect(harm!.homes).toBeGreaterThan(0);
    expect(industryHarm(state, p.result.affected, 'low')).toMatchObject({ stage: 1, homes: 0 });
    for (const i of p.result.affected) expect(harm!.tiles).not.toContain(i); // the new lots themselves: industry
    const bands = previewTiles(state.world, p).harm!;
    expect(bands.flat().length).toBe(harm!.tiles.length);
    // Over existing industrial lots of another density: nothing new pollutes.
    run(state, { type: 'zone', zone: 'I', rect: { x: 9, y: HIGHWAY_ROW + 1, w: 3, h: 2 }, density: 'low' });
    const denser = TOOLS['zone-i'].target(state, drag(9, HIGHWAY_ROW + 1, 11, HIGHWAY_ROW + 2), { zoneDensity: 'high', underground: false });
    const result = validateCommand(state, denser.cmd!);
    expect(result.affected.length).toBe(6);
    expect(TOOLS['zone-i'].inform!(state, { ...denser, cmd: denser.cmd! }, result)).toMatchObject({ harm: { tiles: [], homes: 0 } });
    for (const id of ['zone-r', 'zone-c'] as const) {
      const other = preview(state, id, drag(20, HIGHWAY_ROW + 1, 22, HIGHWAY_ROW + 2));
      expect(other.info, id).toMatchObject({ harm: null });
      expect(previewTiles(state.world, other).harm, id).toEqual([[], [], []]);
    }
  });
});
