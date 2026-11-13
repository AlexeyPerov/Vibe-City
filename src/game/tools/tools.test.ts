import { describe, expect, it } from 'vitest';
import { BALANCE } from '../../core/config/balance.ts';
import { recomputeRoadNetwork } from '../../core/rules/roads.ts';
import { validateCommand } from '../../core/rules/validate.ts';
import { blankGame, HIGHWAY_ROW, stampBuilding } from '../../core/rules/test-helpers.ts';
import { RoadType } from '../../core/types.ts';
import { selectionOutline } from './inspect.ts';
import { describePreview } from './preview-model.ts';
import { TOOL_DEFS, TOOLS } from './registry.ts';
import { TOOL_IDS, type ToolGesture } from './types.ts';

const drag = (sx: number, sy: number, ex: number, ey: number, shift = false): ToolGesture => ({
  start: { x: sx, y: sy },
  end: { x: ex, y: ey },
  shift,
  dragging: true,
});

describe('tool registry', () => {
  it('has every tool once, with the GAME_DESIGN §12 hotkeys', () => {
    expect(TOOL_DEFS.map((d) => d.tool.id).sort()).toEqual([...TOOL_IDS].sort());
    const keys = Object.fromEntries(TOOL_DEFS.map((d) => [d.tool.id, d.hotkey]));
    expect(keys).toEqual({
      inspect: 'Q',
      road: 'R',
      'zone-r': '1',
      'zone-c': '2',
      'zone-i': '3',
      dezone: '4',
      bulldoze: 'X',
      'place-power': 'P',
      'place-water': 'U',
    });
    const codes = TOOL_DEFS.flatMap((d) => d.codes);
    expect(new Set(codes).size).toBe(codes.length);
    expect(TOOLS.inspect.build).toBe(false);
    expect(TOOL_IDS.filter((id) => TOOLS[id].build)).toHaveLength(TOOL_IDS.length - 1);
  });
});

describe('tool commands', () => {
  const state = blankGame();

  it('road: L-shaped buildRoad path, Shift swaps the corner', () => {
    const t = TOOLS.road.target(state, drag(2, 2, 5, 3));
    expect(t.cmd).toEqual({
      type: 'buildRoad',
      path: [
        { x: 2, y: 2 },
        { x: 3, y: 2 },
        { x: 4, y: 2 },
        { x: 5, y: 2 },
        { x: 5, y: 3 },
      ],
    });
    expect(t.area).toEqual({ x: 2, y: 2, w: 4, h: 2 });
    const swapped = TOOLS.road.target(state, drag(2, 2, 5, 3, true));
    expect(swapped.cmd).toMatchObject({ path: [{ x: 2, y: 2 }, { x: 2, y: 3 }, { x: 3, y: 3 }, { x: 4, y: 3 }, { x: 5, y: 3 }] });
  });

  it('zones, dezone and bulldoze take the normalised drag rectangle', () => {
    const rect = { x: 3, y: 6, w: 4, h: 3 };
    // Without options the zone tools zone at the default density of a new zone, low (proto-2 §1).
    expect(TOOLS['zone-r'].target(state, drag(6, 8, 3, 6)).cmd).toEqual({ type: 'zone', rect, zone: 'R', density: 'low' });
    expect(TOOLS['zone-c'].target(state, drag(3, 8, 6, 6)).cmd).toEqual({ type: 'zone', rect, zone: 'C', density: 'low' });
    expect(TOOLS['zone-i'].target(state, drag(6, 6, 3, 8)).cmd).toEqual({ type: 'zone', rect, zone: 'I', density: 'low' });
    expect(TOOLS.dezone.target(state, drag(3, 6, 6, 8)).cmd).toEqual({ type: 'dezone', rect });
    expect(TOOLS.bulldoze.target(state, drag(6, 8, 3, 6)).cmd).toEqual({ type: 'bulldoze', rect });
  });

  it('the zone tools name the density the player chose; other tools ignore it', () => {
    const rect = { x: 3, y: 6, w: 4, h: 3 };
    for (const zoneDensity of ['low', 'medium', 'high'] as const) {
      const options = { zoneDensity };
      expect(TOOLS['zone-c'].target(state, drag(6, 8, 3, 6), options).cmd).toEqual({ type: 'zone', rect, zone: 'C', density: zoneDensity });
      expect(TOOLS.dezone.target(state, drag(6, 8, 3, 6), options).cmd).toEqual({ type: 'dezone', rect });
    }
  });

  it('place: footprint anchored at the cursor tile; free footprint green, a road under it red', () => {
    const power = TOOLS['place-power'].target(state, drag(1, 1, 10, 12));
    expect(power.cmd).toEqual({ type: 'placeBuilding', kind: 'power_plant', x: 10, y: 12 });
    expect(power.outline).toEqual({ x: 10, y: 12, w: BALANCE.utilities.power_plant.w, h: BALANCE.utilities.power_plant.h });
    const water = TOOLS['place-water'].target(state, drag(10, 12, 10, 12));
    expect(water.outline).toEqual({ x: 10, y: 12, w: 1, h: 1 });

    const footprint = [12 * 32 + 10, 12 * 32 + 11, 13 * 32 + 10, 13 * 32 + 11];
    const result = validateCommand(state, power.cmd!);
    const preview = describePreview(state.world, 'place-power', 'hover', { ...power, cmd: power.cmd! }, result);
    expect(preview.issue).toBeNull();
    expect(preview.severity).toBe('ok');
    expect(preview.okTiles).toEqual(footprint);
    expect(preview.badTiles).toEqual([]);
    expect(preview.outline).toEqual(power.outline);

    const onHighway = TOOLS['place-power'].target(state, drag(10, HIGHWAY_ROW, 10, HIGHWAY_ROW));
    const blocked = describePreview(state.world, 'place-power', 'hover', { ...onHighway, cmd: onHighway.cmd! }, validateCommand(state, onHighway.cmd!));
    expect(blocked.issue).toBe('occupied');
    expect(blocked.severity).toBe('blocked');
    expect(blocked.okTiles).toEqual([]);
    expect(blocked.badTiles).toEqual([HIGHWAY_ROW * 32 + 10, HIGHWAY_ROW * 32 + 11]);
  });

  it('place: warns (without blocking) when the footprint is out of reach of the road network', () => {
    const preview = (x: number, y: number, s = state) => {
      const target = TOOLS['place-power'].target(s, drag(x, y, x, y));
      return describePreview(s.world, 'place-power', 'hover', { ...target, cmd: target.cmd! }, validateCommand(s, target.cmd!));
    };
    // The highway is a connected road: within the access radius of it the plant works.
    const radius = BALANCE.roads.accessRadius;
    const near = preview(10, HIGHWAY_ROW + 1 + radius - 1);
    expect(near).toMatchObject({ severity: 'ok', issue: null, warning: null });
    const far = preview(10, HIGHWAY_ROW + 1 + radius);
    expect(far).toMatchObject({ severity: 'ok', issue: null, warning: 'off_network' });
    expect(preview(10, 25).okTiles).toHaveLength(4); // still placeable: the warning is advice
    expect(TOOLS['place-water'].target(state, drag(10, 25, 10, 25)).warning).toBe('off_network');
    // A road connected to the highway brings it into reach; a blocked footprint shows its issue only.
    const s = blankGame();
    s.world.road[22 * s.world.width + 9] = RoadType.Road; // a road on its own, not connected
    recomputeRoadNetwork(s.world);
    expect(preview(10, 22, s).warning).toBe('off_network');
    const withRoad = blankGame();
    for (let y = HIGHWAY_ROW + 1; y <= 22; y++) withRoad.world.road[y * withRoad.world.width + 9] = RoadType.Road;
    recomputeRoadNetwork(withRoad.world);
    expect(preview(10, 22, withRoad).warning).toBeNull();
    expect(preview(10, 24, withRoad).warning).toBeNull(); // 3 tiles from the road's end
    expect(preview(10, 25, withRoad).warning).toBe('off_network'); // 4
    expect(preview(9, 22, withRoad)).toMatchObject({ issue: 'occupied', warning: null });
    expect(TOOLS['place-power'].target(state, drag(31, 25, 31, 25)).warning).toBeUndefined(); // off the map: out_of_bounds instead
  });

  it('bulldoze: one tile of a 2×2 building previews and outlines the whole building', () => {
    const s = blankGame();
    stampBuilding(s, { x: 10, y: 10, w: 2, h: 2, kind: 'C', level: 3 });
    const target = TOOLS.bulldoze.target(s, drag(11, 11, 11, 11));
    expect(target.outline).toEqual({ x: 10, y: 10, w: 2, h: 2 });
    const result = validateCommand(s, target.cmd!);
    const preview = describePreview(s.world, 'bulldoze', 'drag', { ...target, cmd: target.cmd! }, result);
    expect(preview.okTiles).toEqual([10 * 32 + 10, 10 * 32 + 11, 11 * 32 + 10, 11 * 32 + 11]);
    expect(preview.result.cost).toBe(BALANCE.costs.bulldozeBuildingPerLevelTile * 3 * 4);
    // A drag over several tiles does not outline (the green tiles show it).
    expect(TOOLS.bulldoze.target(s, drag(9, 9, 11, 11)).outline).toBeNull();
  });

  it('inspect: no command; the selection outline covers the building', () => {
    const s = blankGame();
    stampBuilding(s, { x: 4, y: 8, w: 2, h: 2 });
    expect(TOOLS.inspect.target(s, drag(5, 9, 5, 9)).cmd).toBeNull();
    expect(selectionOutline(s, { x: 5, y: 9 })).toEqual({ x: 4, y: 8, w: 2, h: 2 });
    expect(selectionOutline(s, { x: 0, y: 0 })).toEqual({ x: 0, y: 0, w: 1, h: 1 });
    expect(selectionOutline(s, { x: 40, y: 0 })).toBeNull();
    expect(selectionOutline(s, null)).toBeNull();
  });

  it('the highway row of the fixture is a highway (sanity)', () => {
    expect(state.world.road[HIGHWAY_ROW * 32]).toBe(RoadType.Highway);
  });
});
