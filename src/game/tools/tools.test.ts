import { describe, expect, it } from 'vitest';
import { stageUse } from '../../core/sim/stages.ts';
import { BALANCE } from '../../core/config/balance.ts';
import { recomputeRoadNetwork } from '../../core/rules/roads.ts';
import { validateCommand } from '../../core/rules/validate.ts';
import { blankGame, HIGHWAY_ROW, stampBuilding } from '../../core/rules/test-helpers.ts';
import { RoadType } from '../../core/types.ts';
import { recomputeUtilities } from '../../core/sim/utilities.ts';
import { DEFAULT_POWER_KIND, DEFAULT_WATER_KIND, defaultKindOf, KIND_ROLES, PLACEABLE_KINDS, placeableSpec } from '../../core/config/civic.ts';
import { selectionOutline } from './inspect.ts';
import { PLACED_KIND } from './place.ts';
import { describePreview } from './preview-model.ts';
import { DENSITY_DOWN_CODES, DENSITY_UP_CODES, ESCAPE_CODE, familyOf, TOOL_DEFS, TOOL_FAMILIES, TOOLS } from './registry.ts';
import { TOOL_IDS, type ToolGesture } from './types.ts';

const drag = (sx: number, sy: number, ex: number, ey: number, shift = false): ToolGesture => ({
  start: { x: sx, y: sy },
  end: { x: ex, y: ey },
  shift,
  dragging: true,
});

describe('tool registry', () => {
  it('has every tool once, with the GAME_DESIGN §12 hotkeys and the P2-09 families', () => {
    expect(TOOL_DEFS.map((d) => d.tool.id).sort()).toEqual([...TOOL_IDS].sort());
    const keys = Object.fromEntries(TOOL_DEFS.map((d) => [d.tool.id, d.hotkey]));
    // P3-13: one placement tool per catalog kind, with its family's key.
    const ROLE_KEY = { police: 'C', fire: 'F', education: 'E', health: 'H', parks: 'K', power: 'P', water: 'U', waste: 'B' } as const;
    expect(keys).toEqual({
      inspect: 'Q',
      road: 'R',
      'zone-r': '1',
      'zone-c': '2',
      'zone-i': '3',
      dezone: '4',
      density: '5',
      bulldoze: 'X',
      landfill: 'B',
      'power-line': 'P', // P4-01: the power family starts with the line
      pipe: 'U', // P4-02: the water family with the pipe
      ...Object.fromEntries(PLACEABLE_KINDS.map((k) => [`place-${k}`, ROLE_KEY[placeableSpec(k).role]])),
    });
    // Every family tool is in exactly one family and has no key of its own; the family's key is its tools' label.
    const inFamilies = TOOL_FAMILIES.flatMap((f) => f.tools);
    expect(new Set(inFamilies).size).toBe(inFamilies.length);
    for (const f of TOOL_FAMILIES) {
      for (const id of f.tools) {
        expect(familyOf(id)).toBe(f.id);
        const def = TOOL_DEFS.find((d) => d.tool.id === id)!;
        expect(def.codes).toEqual([]);
        expect(def.hotkey).toBe(f.hotkey);
      }
    }
    expect(familyOf('road')).toBeNull();
    // No key is bound twice, and none is a camera or game key of input.ts.
    const codes = [...TOOL_DEFS.flatMap((d) => d.codes), ...TOOL_FAMILIES.flatMap((f) => f.codes), ...DENSITY_DOWN_CODES, ...DENSITY_UP_CODES, ESCAPE_CODE];
    expect(new Set(codes).size).toBe(codes.length);
    const reserved = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'BracketLeft', 'BracketRight', 'KeyG', 'KeyO', 'F3'];
    for (const code of codes) expect(reserved).not.toContain(code);
    expect(TOOLS.inspect.build).toBe(false);
    expect(TOOL_IDS.filter((id) => TOOLS[id].build)).toHaveLength(TOOL_IDS.length - 1);
  });

  it('one placement tool per catalog kind (P3-13); the eight families cover every role, each in catalog order, and start on the proto-2 successor', () => {
    expect(PLACED_KIND).toEqual(Object.fromEntries(PLACEABLE_KINDS.map((k) => [`place-${k}`, k])));
    expect(TOOL_FAMILIES.map((f) => f.id)).toEqual(KIND_ROLES);
    for (const f of TOOL_FAMILIES) {
      // Every kind is in its palette: the water treatment plant joined Water when it began to clean water (P4-04).
      const kinds = PLACEABLE_KINDS.filter((k) => placeableSpec(k).role === f.id).map((k) => `place-${k}`);
      // Waste starts with the landfill, power with the power line (P4-01).
      const lead = f.id === 'waste' ? ['landfill'] : f.id === 'power' ? ['power-line'] : f.id === 'water' ? ['pipe'] : [];
      expect(f.tools, f.id).toEqual([...lead, ...kinds]);
      expect(f.tools).toContain(f.first);
      expect(f.codes).toEqual([`Key${f.hotkey}`]);
    }
    const first = Object.fromEntries(TOOL_FAMILIES.map((f) => [f.id, f.first]));
    expect(first).toEqual({
      police: `place-${defaultKindOf('police')}`,
      fire: `place-${defaultKindOf('fire')}`,
      education: `place-${defaultKindOf('education')}`,
      health: `place-${defaultKindOf('health')}`,
      parks: 'place-park',
      power: `place-${DEFAULT_POWER_KIND}`,
      water: `place-${DEFAULT_WATER_KIND}`,
      waste: 'landfill',
    });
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
      const options = { zoneDensity, underground: false };
      expect(TOOLS['zone-c'].target(state, drag(6, 8, 3, 6), options).cmd).toEqual({ type: 'zone', rect, zone: 'C', density: zoneDensity });
      expect(TOOLS.dezone.target(state, drag(6, 8, 3, 6), options).cmd).toEqual({ type: 'dezone', rect });
    }
  });

  it('place: footprint anchored at the cursor tile; free footprint green, a road under it red', () => {
    const plant = placeableSpec(DEFAULT_POWER_KIND);
    const power = TOOLS['place-coal_plant'].target(state, drag(1, 1, 10, 12));
    expect(power.cmd).toEqual({ type: 'placeBuilding', kind: 'coal_plant', x: 10, y: 12 });
    expect(power.outline).toEqual({ x: 10, y: 12, w: plant.w, h: plant.h });
    const water = TOOLS['place-water_pump'].target(state, drag(10, 12, 10, 12));
    expect(water.outline).toEqual({ x: 10, y: 12, w: 1, h: 1 });

    // The 4×4 coal plant: rows 12..15, columns 10..13.
    const footprint = [12, 13, 14, 15].flatMap((y) => [10, 11, 12, 13].map((x) => y * 32 + x));
    const result = validateCommand(state, power.cmd!);
    const preview = describePreview(state.world, 'place-coal_plant', 'hover', { ...power, cmd: power.cmd! }, result);
    expect(preview.issue).toBeNull();
    expect(preview.severity).toBe('ok');
    expect(preview.okTiles).toEqual(footprint);
    expect(preview.badTiles).toEqual([]);
    expect(preview.outline).toEqual(power.outline);

    const onHighway = TOOLS['place-coal_plant'].target(state, drag(10, HIGHWAY_ROW, 10, HIGHWAY_ROW));
    const blocked = describePreview(state.world, 'place-coal_plant', 'hover', { ...onHighway, cmd: onHighway.cmd! }, validateCommand(state, onHighway.cmd!));
    expect(blocked.issue).toBe('occupied');
    expect(blocked.severity).toBe('blocked');
    expect(blocked.okTiles).toEqual([]);
    expect(blocked.badTiles).toEqual([10, 11, 12, 13].map((x) => HIGHWAY_ROW * 32 + x));
  });

  it('place: warns (without blocking) when the footprint is out of reach of the road network', () => {
    const preview = (x: number, y: number, s = state) => {
      const target = TOOLS['place-coal_plant'].target(s, drag(x, y, x, y));
      return describePreview(s.world, 'place-coal_plant', 'hover', { ...target, cmd: target.cmd! }, validateCommand(s, target.cmd!));
    };
    // The highway is a connected road: within the access radius of it the plant works.
    const radius = BALANCE.roads.accessRadius;
    const near = preview(10, HIGHWAY_ROW + 1 + radius - 1);
    expect(near).toMatchObject({ severity: 'ok', issue: null, warnings: [] });
    const far = preview(10, HIGHWAY_ROW + 1 + radius);
    expect(far).toMatchObject({ severity: 'ok', issue: null, warnings: ['no_road'] });
    const plant = placeableSpec(DEFAULT_POWER_KIND);
    expect(preview(10, 25).okTiles).toHaveLength(plant.w * plant.h); // still placeable: the warning is advice
    // A pump needs power too (and there is no plant on the blank map).
    expect(TOOLS['place-water_pump'].target(state, drag(10, 25, 10, 25)).warnings).toEqual(['no_road', 'no_power']);
    // A road connected to the highway brings it into reach; a blocked footprint shows its issue only.
    const s = blankGame();
    s.world.road[22 * s.world.width + 9] = RoadType.Road; // a road on its own, not connected
    recomputeRoadNetwork(s.world);
    expect(preview(10, 22, s).warnings).toEqual(['no_road']);
    const withRoad = blankGame();
    for (let y = HIGHWAY_ROW + 1; y <= 22; y++) withRoad.world.road[y * withRoad.world.width + 9] = RoadType.Road;
    recomputeRoadNetwork(withRoad.world);
    expect(preview(10, 22, withRoad).warnings).toEqual([]);
    expect(preview(10, 24, withRoad).warnings).toEqual([]); // 3 tiles from the road's end
    expect(preview(10, 25, withRoad).warnings).toEqual(['no_road']); // 4
    expect(preview(9, 22, withRoad)).toMatchObject({ issue: 'occupied', warnings: [] });
    expect(TOOLS['place-coal_plant'].target(state, drag(31, 25, 31, 25)).warnings).toBeUndefined(); // off the map: out_of_bounds instead
  });

  it('bulldoze: one tile of a 2×2 building previews and outlines the whole building', () => {
    const s = blankGame();
    stampBuilding(s, { x: 10, y: 10, w: 2, h: 2, kind: 'C', stage: 3 });
    const target = TOOLS.bulldoze.target(s, drag(11, 11, 11, 11));
    expect(target.outline).toEqual({ x: 10, y: 10, w: 2, h: 2 });
    const result = validateCommand(s, target.cmd!);
    const preview = describePreview(s.world, 'bulldoze', 'drag', { ...target, cmd: target.cmd! }, result);
    expect(preview.okTiles).toEqual([10 * 32 + 10, 10 * 32 + 11, 11 * 32 + 10, 11 * 32 + 11]);
    expect(preview.result.cost).toBe(BALANCE.money.demolish.buildingPerLevelTile * 3 * 4);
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

describe('power line tool (P4-01)', () => {
  it('drags an L path like the road tool; the tooltip says the upkeep, the skips and what the line connects', () => {
    const state = blankGame();
    const tool = TOOLS['power-line'];
    const target = tool.target(state, drag(2, 10, 6, 12));
    expect(target.cmd).toEqual({
      type: 'buildPowerLine',
      path: [
        { x: 2, y: 10 }, { x: 3, y: 10 }, { x: 4, y: 10 }, { x: 5, y: 10 }, { x: 6, y: 10 }, { x: 6, y: 11 }, { x: 6, y: 12 },
      ],
    });
    // A turbine by the highway at one end, a house 4 tiles past the other: the line connects them.
    const y = HIGHWAY_ROW + 2;
    stampBuilding(state, { kind: 'wind_turbine', x: 0, y, w: 2, h: 1 });
    stampBuilding(state, { kind: 'R', x: 12, y });
    stampBuilding(state, { kind: 'R', x: 5, y }); // on the path: skipped
    recomputeUtilities(state);
    const line = tool.target(state, drag(2, y, 8, y));
    const result = validateCommand(state, line.cmd!);
    const info = tool.inform!(state, { ...line, cmd: line.cmd! }, result);
    expect(info).toMatchObject({ type: 'line', outlook: { tiles: 6, skipped: 1, grids: 2, powered: 1, newlyPowered: stageUse({ kind: 'R', stage: 1, w: 1, h: 1 }, 'power') } });
    // 6 tiles × 0.10 = 0.60 a month: the line rounds to 1.
    expect(info?.type === 'line' && info.outlook.upkeep).toBe(1);
  });
});

describe('water pipe tool and the Underground bulldozer (P4-02)', () => {
  it('drags an L path of pipes; on the Underground view the bulldozer takes pipes out of its rectangle', () => {
    const state = blankGame();
    expect(TOOLS.pipe.target(state, drag(2, 10, 4, 11)).cmd).toEqual({
      type: 'buildPipe',
      path: [{ x: 2, y: 10 }, { x: 3, y: 10 }, { x: 4, y: 10 }, { x: 4, y: 11 }],
    });
    const rect = { x: 2, y: 10, w: 3, h: 2 };
    expect(TOOLS.bulldoze.target(state, drag(2, 10, 4, 11)).cmd).toEqual({ type: 'bulldoze', rect });
    expect(TOOLS.bulldoze.target(state, drag(2, 10, 4, 11), { zoneDensity: 'low', underground: true }).cmd).toEqual({ type: 'removePipes', rect });
  });
});
