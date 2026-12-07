import { describe, expect, it } from 'vitest';
import { RoadMask } from '../../core/rules/roads.ts';
import { RoadType } from '../../core/types.ts';
import { createWorld, type World } from '../../core/world/world.ts';
import { BRIDGE_CLEARANCE, bridgeRun, deckAt, isBridge, rampLift, rampsAt, roadSurfaceY } from './bridges.ts';
import { TerrainSampler } from './height-sampler.ts';

/** 12×5 map, a river on columns 4..7 (bed 4 m) under a water level of 20 m, land at 24 m; a road on row 2. */
function riverCity(): { world: World; terrain: TerrainSampler } {
  const world = createWorld(12, 5);
  for (let y = 0; y < 5; y++) for (let x = 0; x < 12; x++) world.elevation[y * 12 + x] = x >= 4 && x <= 7 ? 4 : x < 4 ? 24 : 40;
  for (let x = 1; x <= 10; x++) {
    world.road[2 * 12 + x] = RoadType.Road;
    world.roadMask[2 * 12 + x] = (x > 1 ? RoadMask.W : 0) | (x < 10 ? RoadMask.E : 0);
  }
  return { world, terrain: new TerrainSampler(world, 20) };
}

describe('bridges', () => {
  it('finds the run of a bridge tile and lays its deck between its land ends, over the water', () => {
    const { world, terrain } = riverCity();
    expect(isBridge(world, terrain, 5, 2)).toBe(true);
    expect(isBridge(world, terrain, 3, 2)).toBe(false);
    const run = bridgeRun(world, terrain, 5, 2)!;
    expect(run).toMatchObject({ alongX: true, across: 2, from: 4, to: 8 });
    expect(bridgeRun(world, terrain, 7, 2)).toEqual(run);
    expect(run.y0).toBeCloseTo(24 / 16, 6);
    expect(run.y1).toBeCloseTo(40 / 16, 6);
    for (let s = 4; s <= 8; s += 0.25) expect(deckAt(run, s, 2.5)).toBeGreaterThanOrEqual(terrain.waterY + BRIDGE_CLEARANCE - 1e-6);
    expect(deckAt(run, 8, 2.5)).toBeCloseTo(40 / 16, 6);
  });

  it('ramps the land ends up to the deck, from nothing at the far edge', () => {
    const { world, terrain } = riverCity();
    const ramps = rampsAt(world, terrain, 3, 2);
    expect(ramps).toHaveLength(1);
    expect(ramps[0]).toMatchObject({ dx: 1, dy: 0 });
    const lift = rampLift(ramps, 3, 2)!;
    expect(lift(3, 2.5)).toBeCloseTo(0, 6);
    const run = bridgeRun(world, terrain, 4, 2)!;
    // At the joint the road meets the deck.
    expect(terrain.groundY(4, 2.5) + lift(4, 2.5)).toBeCloseTo(deckAt(run, 4, 2.5), 5);
    expect(roadSurfaceY(world, terrain, 3, 2, 4, 2.5)).toBeCloseTo(deckAt(run, 4, 2.5), 5);
    expect(rampsAt(world, terrain, 1, 2)).toHaveLength(0);
  });

  it('knows no bridges on a map without water', () => {
    const { world } = riverCity();
    const dry = new TerrainSampler(world, 0);
    expect(bridgeRun(world, dry, 5, 2)).toBeNull();
    expect(rampsAt(world, dry, 3, 2)).toHaveLength(0);
  });
});
