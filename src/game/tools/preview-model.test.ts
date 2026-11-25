import { describe, expect, it } from 'vitest';
import type { Command } from '../../core/rules/commands.ts';
import { BALANCE } from '../../core/config/balance.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding } from '../../core/rules/test-helpers.ts';
import { validateCommand } from '../../core/rules/validate.ts';
import type { GameState } from '../../core/state.ts';
import type { TileRect } from '../../core/types.ts';
import { describePreview, type ToolPreview } from './preview-model.ts';

const W = 32;
const at = (x: number, y: number): number => y * W + x;

function previewRect(state: GameState, cmd: Command & { rect: TileRect }): ToolPreview {
  const result = validateCommand(state, cmd);
  return describePreview(state.world, 'zone-r', 'drag', { cmd, area: cmd.rect, outline: null }, result);
}

describe('describePreview', () => {
  it('green for affected tiles, nothing red when everything applies', () => {
    const p = previewRect(blankGame(), { type: 'zone', zone: 'R', rect: { x: 2, y: 8, w: 2, h: 1 } });
    expect(p.okTiles).toEqual([at(2, 8), at(3, 8)]);
    expect(p.badTiles).toEqual([]);
    expect(p.issue).toBeNull();
    expect(p.severity).toBe('ok');
  });

  it('zone over the highway: the road tiles are red, the rest green (partial)', () => {
    const p = previewRect(blankGame(), { type: 'zone', zone: 'R', rect: { x: 5, y: HIGHWAY_ROW - 1, w: 2, h: 3 } });
    expect(p.badTiles).toEqual([at(5, HIGHWAY_ROW), at(6, HIGHWAY_ROW)]);
    expect(p.okTiles).toHaveLength(4);
    expect(p.issue).toBe('on_road');
    expect(p.severity).toBe('partial');
    expect(p.result.cost).toBe(4 * BALANCE.money.zoneCost.low);
  });

  it('red tiles are exactly the tiles of the error issues', () => {
    const s = blankGame();
    run(s, { type: 'zone', zone: 'R', rect: { x: 9, y: 9, w: 3, h: 3 } });
    stampBuilding(s, { x: 10, y: 10 });
    const p = previewRect(s, { type: 'dezone', rect: { x: 8, y: 9, w: 4, h: 3 } });
    expect(p.result.issues).toEqual([{ code: 'occupied', tiles: [at(10, 10)] }]);
    expect(p.badTiles).toEqual([at(10, 10)]);
    expect(p.okTiles).toHaveLength(8);
    expect(p.severity).toBe('partial');
  });

  it('nothing to change is idle, not an error', () => {
    const p = previewRect(blankGame(), { type: 'dezone', rect: { x: 9, y: 9, w: 3, h: 3 } });
    expect(p.badTiles).toEqual([]);
    expect(p.severity).toBe('idle');
    expect(p.issue).toBe('nothing_to_do');
  });

  it('same_zone is not an error: no red, idle when it is all there is', () => {
    const s = blankGame();
    const rect = { x: 2, y: 8, w: 2, h: 2 };
    run(s, { type: 'zone', zone: 'R', rect });
    const p = previewRect(s, { type: 'zone', zone: 'R', rect });
    expect(p.result.issues).toEqual([{ code: 'same_zone', tiles: [at(2, 8), at(3, 8), at(2, 9), at(3, 9)] }]);
    expect(p.badTiles).toEqual([]);
    expect(p.okTiles).toEqual([]);
    expect(p.severity).toBe('idle');
    expect(p.issue).toBe('same_zone');
  });

  it('not enough money: what would change turns red and the reason is insufficient_funds', () => {
    const s = blankGame({ funds: 15 });
    const p = previewRect(s, { type: 'zone', zone: 'R', rect: { x: 5, y: HIGHWAY_ROW - 1, w: 2, h: 3 } });
    expect(p.result.ok).toBe(false);
    expect(p.result.cost).toBe(4 * BALANCE.money.zoneCost.low);
    expect(p.issue).toBe('insufficient_funds');
    expect(p.severity).toBe('blocked');
    expect(p.okTiles).toEqual([]);
    // The highway tiles (on_road) and the four tiles that cannot be paid for.
    expect(p.badTiles.sort((a, b) => a - b)).toEqual(
      [at(5, 3), at(6, 3), at(5, HIGHWAY_ROW), at(6, HIGHWAY_ROW), at(5, 5), at(6, 5)].sort((a, b) => a - b),
    );
  });

  it('a road path that fails without tiles of its own reddens the path, not its bounding box', () => {
    const s = blankGame({ funds: -1 });
    const path = [{ x: 1, y: 10 }, { x: 2, y: 10 }, { x: 2, y: 11 }];
    const cmd: Command = { type: 'buildRoad', path };
    const result = validateCommand(s, cmd);
    const p = describePreview(s.world, 'road', 'drag', { cmd, area: { x: 1, y: 10, w: 2, h: 2 }, cells: path, outline: null }, result);
    expect(p.issue).toBe('insufficient_funds');
    expect(p.badTiles.sort((a, b) => a - b)).toEqual([at(1, 10), at(2, 10), at(2, 11)]);
  });

  it('a rejection with neither tiles nor affected reddens the whole gesture area', () => {
    const s = blankGame();
    const area = { x: 31, y: 30, w: 4, h: 4 }; // the 4×4 coal plant, mostly off the 32×32 map
    const cmd: Command = { type: 'placeBuilding', kind: 'coal_plant', x: 31, y: 30 };
    const p = describePreview(s.world, 'place-coal_plant', 'hover', { cmd, area, outline: area }, validateCommand(s, cmd));
    expect(p.badTiles.sort((a, b) => a - b)).toEqual([at(31, 30), at(31, 31)]);
    expect(p.issue).toBe('out_of_bounds');
    expect(p.severity).toBe('blocked');
  });
});
