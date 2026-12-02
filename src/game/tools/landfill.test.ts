import { describe, expect, it } from 'vitest';
import { BALANCE } from '../../core/config/balance.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding } from '../../core/rules/test-helpers.ts';
import { validateCommand } from '../../core/rules/validate.ts';
import { landfillHarm } from '../../core/sim/placement-effects.ts';
import { landfillOutlook } from '../../core/sim/placement.ts';
import { ZoneType } from '../../core/types.ts';
import { landfillStoredAt } from '../../core/world/waste-store.ts';
import { describePreview, previewTiles } from './preview-model.ts';
import { TOOLS } from './registry.ts';
import { TOOL_IDS, type ToolGesture, type ToolId } from './types.ts';

const W = 32;
const at = (x: number, y: number): number => y * W + x;
const Y = HIGHWAY_ROW + 2;
const L = { ...BALANCE.sanitation.landfill, ...BALANCE.money.landfill };

const drag = (sx: number, sy: number, ex: number, ey: number): ToolGesture => ({
  start: { x: sx, y: sy },
  end: { x: ex, y: ey },
  shift: false,
  dragging: true,
});

function preview(state: ReturnType<typeof blankGame>, id: ToolId, g: ToolGesture) {
  const tool = TOOLS[id];
  const target = tool.target(state, g, { zoneDensity: 'high', underground: false });
  if (!target.cmd) return null;
  const withCmd = { ...target, cmd: target.cmd };
  const result = validateCommand(state, withCmd.cmd);
  return describePreview(state.world, id, 'drag', withCmd, result, tool.inform?.(state, withCmd, result) ?? null);
}

describe('landfill tool (P2-09)', () => {
  it('a drag rectangle → zoneLandfill at the per-tile price; preview cost = charge; upkeep, storage and reach of roads', () => {
    const state = blankGame({ funds: 10_000 });
    const p = preview(state, 'landfill', drag(10, Y, 12, Y + 1))!;
    expect(p.cmd).toEqual({ type: 'zoneLandfill', rect: { x: 10, y: Y, w: 3, h: 2 } });
    expect(p.okTiles).toHaveLength(6);
    expect(p.result.cost).toBe(6 * L.zoneCost);
    expect(p.info).toEqual({ type: 'landfill', outlook: landfillOutlook(state, p.result.affected), harm: landfillHarm(state, p.result.affected) });
    const { spent } = run(state, p.cmd);
    expect(spent).toBe(p.result.cost);
    expect(state.world.zone[at(11, Y + 1)]).toBe(ZoneType.Landfill);
    // Again over the same tiles: free, not red.
    const again = preview(state, 'landfill', drag(10, Y, 12, Y + 1))!;
    expect(again).toMatchObject({ severity: 'idle', badTiles: [], issue: 'same_zone' });
    expect(again.result.cost).toBe(0);
  });

  it('roads are red; tiles out of road reach are counted for the warning and drawn amber', () => {
    const state = blankGame({ funds: 10_000 });
    const p = preview(state, 'landfill', drag(4, HIGHWAY_ROW, 5, HIGHWAY_ROW + 8))!;
    expect(p.issue).toBe('on_road');
    expect(p.badTiles).toEqual([at(4, HIGHWAY_ROW), at(5, HIGHWAY_ROW)]);
    const radius = BALANCE.roads.accessRadius;
    const rows = (from: number, n: number): number[] => Array.from({ length: n }, (_, k) => [at(4, from + k), at(5, from + k)]).flat();
    const far = rows(HIGHWAY_ROW + radius + 1, 8 - radius);
    expect(p.info).toMatchObject({ type: 'landfill', outlook: { tiles: 16, offNetwork: far } });
    // Zoned and charged like the rest, but they take no waste until a road comes: amber, not green.
    expect(p.warnTiles).toEqual(far);
    expect(p.okTiles).toEqual(rows(HIGHWAY_ROW + 1, radius));
    expect(p.result.cost).toBe(16 * L.zoneCost);
  });

  it('a strip one tile wide is red with the reason: a landfill goes in blocks of 2×2 or more (P3-09)', () => {
    const state = blankGame({ funds: 10_000 });
    const p = preview(state, 'landfill', drag(10, Y, 14, Y))!;
    expect(p.issue).toBe('landfill_block');
    expect(p.badTiles).toHaveLength(5);
    expect(p.okTiles).toEqual([]);
    expect(p.result.ok).toBe(false);
  });
});

describe('a landfill holding waste: no tool gets around it (A15)', () => {
  /** Landfill on x 10..11, y Y..Y+1; (10, Y) holds waste, the other tiles are empty. */
  function town() {
    const state = blankGame({ funds: 1_000_000 });
    expect(run(state, { type: 'zoneLandfill', rect: { x: 10, y: Y, w: 2, h: 2 } }).result.ok).toBe(true);
    state.waste.landfill = [{ tile: at(10, Y), stored: 500, remainder: 0 }];
    return state;
  }

  it('every build tool over the held tile leaves it a landfill with its waste, and says why where it would act', () => {
    for (const id of TOOL_IDS) {
      const tool = TOOLS[id];
      if (!tool.build) continue;
      const state = town();
      // Drag tools from the held tile across the landfill; placement tools anchored on it.
      const g = id === 'road' ? drag(10, Y, 10, Y + 1) : tool.frame === 'none' ? drag(10, Y, 10, Y) : drag(10, Y, 11, Y + 1);
      const p = preview(state, id, g)!;
      // Pipes lie under anything, a landfill too (P4-02): the landfill and its waste stay above them.
      if (id === 'pipe') continue;
      expect(p.okTiles, id).not.toContain(at(10, Y));
      run(state, p.cmd);
      expect(state.world.zone[at(10, Y)], id).toBe(ZoneType.Landfill);
      expect(landfillStoredAt(state.waste, at(10, Y)), id).toBe(500);
      expect(state.world.road[at(10, Y)], id).toBe(0);
      expect(state.world.building[at(10, Y)], id).toBe(0);
      // Tools that would change the tile name the reason; landfill zoning is a free repeat.
      const codes = p.result.issues.filter((i) => i.tiles?.includes(at(10, Y))).map((i) => i.code);
      const expected = id === 'landfill' ? 'same_zone' : id === 'density' || id.startsWith('place-') && !['place-coal_plant', 'place-water_pump'].includes(id) ? null : 'landfill_not_empty';
      if (expected) expect(codes, id).toContain(expected);
      else expect(codes.length, id).toBeGreaterThan(0); // civic: landfill_not_empty, density: special_zone
    }
  });

  it('empty landfill tiles: dezone frees them, bulldoze leaves them, the held one stays', () => {
    const state = town();
    const p = preview(state, 'dezone', drag(10, Y, 11, Y + 1))!;
    expect(p.severity).toBe('partial');
    expect(p.issue).toBe('landfill_not_empty');
    expect(p.badTiles).toEqual([at(10, Y)]);
    expect(p.okTiles).toHaveLength(3);
    run(state, p.cmd);
    expect(state.world.zone[at(11, Y)]).toBe(ZoneType.None);
    expect(state.world.zone[at(10, Y)]).toBe(ZoneType.Landfill);
  });
});

describe('landfill NIMBY in the preview (UX review, Medium 2, P2-D55; P3-09)', () => {
  it('homes within its radius are counted and drawn; the new tiles themselves are not', () => {
    const state = blankGame({ funds: 10_000 });
    run(state, { type: 'zone', zone: 'R', rect: { x: 8, y: HIGHWAY_ROW + 1, w: 6, h: 1 }, density: 'low' });
    for (const x of [8, 10, 12]) stampBuilding(state, { x, y: HIGHWAY_ROW + 1 });
    const p = preview(state, 'landfill', drag(10, Y + 1, 11, Y + 2))!;
    const harm = p.info?.type === 'landfill' ? p.info.harm : null;
    expect(harm).toEqual(landfillHarm(state, p.result.affected));
    // −100 two tiles away is far below the floor of the homes' Res sum: they lose all 24 of it (BALANCE §13 P).
    expect(harm).toMatchObject({ homes: 3, most: BALANCE.parks.cap.R });
    for (const i of p.result.affected) expect(harm!.tiles).not.toContain(i);
    expect(previewTiles(state.world, p).harm!.flat()).toHaveLength(harm!.tiles.length);
  });
});
