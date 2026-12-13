import { describe, expect, it } from 'vitest';
import { BALANCE } from '../../core/config/balance.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding } from '../../core/rules/test-helpers.ts';
import { validateCommand } from '../../core/rules/validate.ts';
import { maxStageOf } from '../../core/sim/stages.ts';
import { DensityCode, type BuildingStage, type ZoneDensity } from '../../core/types.ts';
import { densityChange } from './density.ts';
import { describePreview, previewTiles } from './preview-model.ts';
import { TOOLS } from './registry.ts';
import type { ToolGesture } from './types.ts';

const W = 32;
const at = (x: number, y: number): number => y * W + x;
const Y = HIGHWAY_ROW + 1;
const gesture = (sx: number, sy: number, ex: number, ey: number): ToolGesture => ({
  start: { x: sx, y: sy },
  end: { x: ex, y: ey },
  shift: false,
  dragging: !(sx === ex && sy === ey),
});

/** A stage just above what `density` allows homes (P5-02: R low 1–3, medium up to 6). */
const ABOVE = (density: ZoneDensity): BuildingStage => (maxStageOf('R', density) + 1) as BuildingStage;

/**
 * A high-density block x 2..9, y Y..Y+2 with a house just above low density on (2, Y), a stage-1 house on (3, Y)
 * and a 2×2 tower above medium density on (5..6, Y..Y+1); the other lots are empty.
 */
function district() {
  const state = blankGame({ funds: 100_000 });
  run(state, { type: 'zone', rect: { x: 2, y: Y, w: 8, h: 3 }, zone: 'R', density: 'high' });
  stampBuilding(state, { x: 2, y: Y, stage: ABOVE('low') });
  stampBuilding(state, { x: 3, y: Y, stage: 1 });
  stampBuilding(state, { x: 5, y: Y, w: 2, h: 2, stage: ABOVE('medium') });
  return state;
}

function brush(state: ReturnType<typeof blankGame>, g: ToolGesture, density: ZoneDensity) {
  const tool = TOOLS.density;
  const target = tool.target(state, g, { zoneDensity: density, underground: false });
  const withCmd = { ...target, cmd: target.cmd! };
  const result = validateCommand(state, withCmd.cmd);
  return describePreview(state.world, 'density', g.dragging ? 'drag' : 'hover', withCmd, result, tool.inform?.(state, withCmd, result) ?? null);
}

describe('density brush (P2-09)', () => {
  it('a drag over a built district: setZoneDensity at the chosen density, priced per changed tile, charged as shown', () => {
    const state = district();
    const p = brush(state, gesture(2, Y, 4, Y + 2), 'low'); // 9 tiles, two houses, no 2×2
    expect(p.cmd).toEqual({ type: 'setZoneDensity', rect: { x: 2, y: Y, w: 3, h: 3 }, density: 'low' });
    expect(p.okTiles).toHaveLength(9);
    expect(p.result.cost).toBe(9 * BALANCE.money.zoneCost.low);
    expect(p.info).toMatchObject({ type: 'density', change: { density: 'low', maxStage: maxStageOf('R', 'low'), lowered: 9, raised: 0, aboveLimit: 1, partial: [] } });
    const { spent } = run(state, p.cmd);
    expect(spent).toBe(p.result.cost);
    expect(state.world.density[at(2, Y)]).toBe(DensityCode.low);
    // The downzone keeps the building: same stage, same record.
    expect(state.buildings.find((b) => b.x === 2 && b.y === Y)).toMatchObject({ stage: ABOVE('low'), state: 'active' });
  });

  it('a 2×2 covered in part: those tiles red with partial_footprint, its whole footprint outlined, the rest applies', () => {
    const state = district();
    const p = brush(state, gesture(4, Y, 5, Y + 2), 'medium'); // covers the left column of the 2×2
    expect(p.issue).toBe('partial_footprint');
    expect(p.reasons).toEqual(['partial_footprint']);
    expect(p.severity).toBe('partial');
    expect(p.badTiles.sort()).toEqual([at(5, Y), at(5, Y + 1)].sort());
    expect(p.outlines).toEqual([{ x: 5, y: Y, w: 2, h: 2 }]);
    expect(previewTiles(state.world, p).outlines).toEqual(p.outlines);
    expect(p.okTiles.sort()).toEqual([at(4, Y), at(4, Y + 1), at(4, Y + 2), at(5, Y + 2)].sort());
    const { spent } = run(state, p.cmd);
    expect(spent).toBe(4 * BALANCE.money.zoneCost.medium);
    expect(state.world.density[at(5, Y)]).toBe(DensityCode.high); // the tower's tiles stayed
  });

  it('a click on one tile of a 2×2 aims at the whole footprint; a single lot stays a single lot', () => {
    const state = district();
    const p = brush(state, gesture(6, Y + 1, 6, Y + 1), 'medium');
    expect(p.cmd).toMatchObject({ rect: { x: 5, y: Y, w: 2, h: 2 } });
    expect(p.outline).toEqual({ x: 5, y: Y, w: 2, h: 2 });
    expect(p.okTiles).toHaveLength(4);
    expect(p.info).toMatchObject({ change: { lowered: 4, aboveLimit: 1 } }); // the tower needs high
    expect(brush(state, gesture(8, Y, 8, Y), 'low').cmd).toMatchObject({ rect: { x: 8, y: Y, w: 1, h: 1 } });
  });

  it('raising: no building above the limit; repeats are free and not red', () => {
    const state = district();
    run(state, { type: 'setZoneDensity', rect: { x: 7, y: Y, w: 3, h: 3 }, density: 'low' });
    const up = brush(state, gesture(6, Y + 2, 9, Y + 2), 'medium');
    // (6, Y+2) is high → medium (lowered); x 7..9 low → medium (raised).
    expect(up.info).toMatchObject({ change: { lowered: 1, raised: 3, aboveLimit: 0 } });
    const same = brush(state, gesture(7, Y, 9, Y), 'low');
    expect(same).toMatchObject({ severity: 'idle', badTiles: [], issue: 'same_density' });
    expect(same.result.cost).toBe(0);
  });

  it('roads and landfill are red, unzoned land is skipped', () => {
    const state = district();
    run(state, { type: 'zoneLandfill', rect: { x: 12, y: Y, w: 2, h: 2 } });
    const p = brush(state, gesture(9, HIGHWAY_ROW, 12, Y), 'low');
    const codes = new Set(p.result.issues.map((i) => i.code));
    expect(codes).toEqual(new Set(['on_road', 'special_zone']));
    expect(new Set(p.reasons)).toEqual(codes); // the tooltip explains both
    expect(p.badTiles).toContain(at(12, Y));
    expect(p.okTiles).toEqual([at(9, Y)]);
  });

  it('densityChange counts abandoned buildings out of the "stop growing" hint', () => {
    const state = district();
    state.buildings.find((b) => b.x === 2 && b.y === Y)!.state = 'abandoned';
    const result = validateCommand(state, { type: 'setZoneDensity', rect: { x: 2, y: Y, w: 2, h: 1 }, density: 'low' });
    expect(densityChange(state, 'low', result)).toMatchObject({ lowered: 2, aboveLimit: 0 });
  });
});
