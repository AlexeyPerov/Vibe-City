import { describe, expect, it } from 'vitest';
import { BALANCE } from '../../core/config/balance.ts';
import { blankGame } from '../../core/rules/test-helpers.ts';
import { validateCommand } from '../../core/rules/validate.ts';
import { idx } from '../../core/world/world.ts';
import { roadTool } from './road.ts';
import type { ToolGesture } from './types.ts';

const drag = (x0: number, y0: number, x1: number, y1: number): ToolGesture => ({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, shift: false, dragging: true });

describe('road tool over water (P5-01, AP-45)', () => {
  it('names the bridge: its water tiles and their price; no line on land', () => {
    const state = blankGame({ funds: 100_000 });
    const { world } = state;
    state.map.waterLevel = 20;
    world.elevation.fill(20);
    for (const x of [14, 15, 16]) world.elevation[idx(world, x, 12)] = 0;
    const target = roadTool.target(state, drag(10, 12, 20, 12));
    const cmd = target.cmd!;
    const result = validateCommand(state, cmd);
    const bridge = 3 * BALANCE.money.road.cost * BALANCE.terrain.bridge.costFactor;
    expect(roadTool.inform?.(state, { ...target, cmd }, result)).toEqual({ type: 'road', bridgeTiles: 3, bridgeCost: bridge, officeCap: 0 });
    expect(result.cost).toBe(8 * BALANCE.money.road.cost + bridge);
    const land = roadTool.target(state, drag(2, 20, 8, 20));
    const landCmd = land.cmd!;
    expect(roadTool.inform?.(state, { ...land, cmd: landCmd }, validateCommand(state, landCmd))).toBeNull();
  });
});
