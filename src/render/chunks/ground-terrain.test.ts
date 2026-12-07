import { describe, expect, it } from 'vitest';
import { blankGame } from '../../core/rules/test-helpers.ts';
import { RoadMask } from '../../core/rules/roads.ts';
import type { GameState } from '../../core/state.ts';
import { RoadType } from '../../core/types.ts';
import type { MeshData } from '../../procgen/mesh-data.ts';
import { BRIDGE_CLEARANCE } from '../terrain/bridges.ts';
import { terrainOf } from '../terrain/height-sampler.ts';
import { buildGroundChunk } from './ground.ts';
import { heightTint, WATER_LIFT, waterColor } from './ground-terrain.ts';

/**
 * 32×32 blank map without a highway: land at 30 m, a river on columns 12..15 (bed 6 m) under a water level of 20 m,
 * a road on row 8 crossing it on a bridge.
 */
function riverGame(): GameState {
  const state = blankGame({ highwayRow: null });
  const { world } = state;
  for (let y = 0; y < world.height; y++) {
    for (let x = 0; x < world.width; x++) world.elevation[y * world.width + x] = x >= 12 && x <= 15 ? 6 : 30 + y;
  }
  state.map.waterLevel = 20;
  for (let x = 8; x <= 19; x++) {
    world.road[8 * world.width + x] = RoadType.Road;
    world.roadMask[8 * world.width + x] = (x > 8 ? RoadMask.W : 0) | (x < 19 ? RoadMask.E : 0);
  }
  return state;
}

function vertices(mesh: MeshData, x0: number, z0: number, x1: number, z1: number): [number, number, number][] {
  const out: [number, number, number][] = [];
  const p = mesh.positions;
  for (let k = 0; k < p.length; k += 3) {
    if (p[k]! >= x0 - 1e-4 && p[k]! <= x1 + 1e-4 && p[k + 2]! >= z0 - 1e-4 && p[k + 2]! <= z1 + 1e-4) out.push([p[k]!, p[k + 1]!, p[k + 2]!]);
  }
  return out;
}

describe('ground on terrain (P5-01)', () => {
  it('lays grass on the ground, the water at its level over the water tiles and nothing of the land under it', () => {
    const state = riverGame();
    const terrain = terrainOf(state);
    const mesh = buildGroundChunk(state, { x: 0, y: 16, w: 16, h: 16 });
    for (const [x, y, z] of vertices(mesh, 2, 20, 6, 24)) expect(y).toBeCloseTo(terrain.groundY(x, z), 4);
    const water = vertices(mesh, 12.2, 20, 14.8, 24);
    expect(water.length).toBeGreaterThan(0);
    for (const [, y] of water) expect(y).toBeCloseTo(terrain.waterY + WATER_LIFT, 4);
    for (const [x, y, z] of vertices(mesh, 0, 16, 11.9, 32)) {
      if (z < 31.9 && x > 0.1) expect(y).toBeGreaterThanOrEqual(terrain.waterY - 1e-4);
    }
  });

  it('lays a bridge deck over the water with its piers below, and ramps the road up to it', () => {
    const state = riverGame();
    const terrain = terrainOf(state);
    const mesh = buildGroundChunk(state, { x: 0, y: 0, w: 16, h: 16 });
    const deck = vertices(mesh, 12.3, 8.3, 13.7, 8.7).filter(([, y]) => y > terrain.waterY + 0.01);
    expect(Math.max(...deck.map(([, y]) => y))).toBeGreaterThanOrEqual(terrain.waterY + BRIDGE_CLEARANCE - 1e-4);
    // A pier reaches down to the bed.
    expect(Math.min(...vertices(mesh, 12.3, 8.1, 12.7, 8.9).map(([, y]) => y))).toBeLessThan(terrain.waterY);
    // The road tile before the bridge rises towards it.
    const near = vertices(mesh, 11.8, 8, 12, 9).map(([, y]) => y);
    expect(Math.max(...near)).toBeGreaterThan(terrain.groundY(12, 8.5) + 0.05);
  });

  it('tints the ground by height and colours the water by depth', () => {
    const state = riverGame();
    const terrain = terrainOf(state);
    const green: [number, number, number] = [0.3, 0.6, 0.2];
    const high = heightTint(green, 7, terrain);
    expect(high[0]).toBeGreaterThan(green[0]);
    const shore = heightTint(green, terrain.waterY, terrain);
    expect(shore[0]).toBeGreaterThan(high[0]);
    expect(waterColor(0)[2]).not.toBeCloseTo(waterColor(10)[2], 2);
  });

  it('keeps a flat map on the plain path', () => {
    const state = blankGame({ highwayRow: 4 });
    const mesh = buildGroundChunk(state, { x: 0, y: 0, w: 16, h: 16 });
    expect(terrainOf(state).flat).toBe(true);
    for (let k = 1; k < mesh.positions.length; k += 3) expect(mesh.positions[k]!).toBeGreaterThanOrEqual(0);
  });
});
