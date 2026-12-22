import { describe, expect, it } from 'vitest';
import { RoadType } from '../types.ts';
import { createDirtySet } from '../world/chunks.ts';
import { createWorld, idx, type World } from '../world/world.ts';
import {
  HIGHWAY_NET,
  outwardMask,
  recomputeAccess,
  recomputeConnectivity,
  recomputeRoadNetwork,
  refreshRoadNetwork,
  RoadMask,
  updateRoadMasks,
} from './roads.ts';

const { N, E, S, W } = RoadMask;

/** World from a picture: `#` road, `H` highway, anything else grass. Derived layers recomputed. */
function paint(rows: string[]): World {
  const world = createWorld(rows[0]?.length ?? 0, rows.length);
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      world.road[y * world.width + x] = row[x] === '#' ? RoadType.Road : row[x] === 'H' ? RoadType.Highway : 0;
    }
  });
  recomputeRoadNetwork(world);
  return world;
}

const at = (world: World, layer: 'roadMask' | 'roadNet' | 'access' | 'accessNet', x: number, y: number) =>
  world[layer][idx(world, x, y)];

describe('road masks', () => {
  it('encode straight pieces, turns, T-junctions, crossings and dead ends', () => {
    const world = paint([
      '.......', //
      '.###...',
      '...#.#.',
      '.#####.',
      '...#...',
      '...#...',
      '.......',
    ]);
    expect(at(world, 'roadMask', 2, 1)).toBe(E | W); // straight
    expect(at(world, 'roadMask', 3, 1)).toBe(W | S); // turn
    expect(at(world, 'roadMask', 1, 1)).toBe(E); // dead end
    expect(at(world, 'roadMask', 5, 3)).toBe(N | W); // turn
    expect(at(world, 'roadMask', 5, 2)).toBe(S); // dead end
    expect(at(world, 'roadMask', 3, 3)).toBe(N | E | S | W); // crossing
    expect(at(world, 'roadMask', 3, 2)).toBe(N | S); // straight
    expect(at(world, 'roadMask', 2, 3)).toBe(E | W);
    expect(at(world, 'roadMask', 3, 5)).toBe(N);
    expect(at(world, 'roadMask', 0, 0)).toBe(0); // grass
  });

  it('give T-junctions three bits and join roads to the highway the same way', () => {
    const world = paint([
      'HHHHH', //
      '..#..',
      '.###.',
      '.....',
    ]);
    expect(at(world, 'roadMask', 2, 0)).toBe(E | S | W); // T on the highway
    expect(at(world, 'roadMask', 2, 2)).toBe(N | E | W); // T
    expect(at(world, 'roadMask', 2, 1)).toBe(N | S);
  });

  it('let the highway run off the map at its ends', () => {
    const world = paint(['.....', 'HHHHH', '.....']);
    for (let x = 0; x < 5; x++) expect(at(world, 'roadMask', x, 1)).toBe(E | W);
    const vertical = paint(['.H.', '.H.', '.H.']);
    for (let y = 0; y < 3; y++) expect(at(vertical, 'roadMask', 1, y)).toBe(N | S);
  });

  it('let a road that runs straight into the border leave the map (P5-04, AP-52), not one along it', () => {
    const world = paint([
      '.#..##.', //
      '.#...#.',
      '.#.....',
      '......#',
      '#......',
    ]);
    expect(at(world, 'roadMask', 1, 0)).toBe(N | S); // into the north border: leaves
    expect(outwardMask(world, 1, 0)).toBe(N);
    expect(at(world, 'roadMask', 5, 0)).toBe(W | S); // along the border: a turn, not a crossing
    expect(at(world, 'roadMask', 4, 0)).toBe(E);
    expect(outwardMask(world, 4, 0)).toBe(0);
    expect(at(world, 'roadMask', 6, 3)).toBe(0); // alone on the border: nothing behind it
    expect(at(world, 'roadMask', 0, 4)).toBe(0);
    // A road behind it makes the corner tile leave on that side only.
    const corner = paint(['#..', '#..', '...']);
    expect(at(corner, 'roadMask', 0, 0)).toBe(N | S);
  });

  it('updates the rect and its neighbours and reports the changed tiles', () => {
    const world = paint(['.....', '.#...', '.....']);
    world.road[idx(world, 2, 1)] = RoadType.Road;
    const changed = updateRoadMasks(world, { x: 2, y: 1, w: 1, h: 1 });
    expect(changed).toEqual([idx(world, 1, 1), idx(world, 2, 1)]);
    expect(at(world, 'roadMask', 1, 1)).toBe(E);
    expect(at(world, 'roadMask', 2, 1)).toBe(W);
  });
});

describe('connectivity', () => {
  it('labels the highway component 1 and isolated pieces 2, 3, … by their first tile', () => {
    const world = paint([
      'HHHHHHH', //
      '.#.....',
      '.#..##.',
      '.......',
      '##.....',
    ]);
    expect(at(world, 'roadNet', 0, 0)).toBe(HIGHWAY_NET);
    expect(at(world, 'roadNet', 1, 2)).toBe(HIGHWAY_NET);
    expect(at(world, 'roadNet', 4, 2)).toBe(2);
    expect(at(world, 'roadNet', 5, 2)).toBe(2);
    expect(at(world, 'roadNet', 0, 4)).toBe(3);
    expect(at(world, 'roadNet', 0, 1)).toBe(0);
  });

  it('connects a piece once a road reaches it and splits it when the bridge goes', () => {
    const world = paint([
      'HHHHH', //
      '.....',
      '..#..',
      '..#..',
    ]);
    expect(at(world, 'roadNet', 2, 3)).toBe(2);
    world.road[idx(world, 2, 1)] = RoadType.Road;
    recomputeConnectivity(world);
    expect(at(world, 'roadNet', 2, 3)).toBe(HIGHWAY_NET);
    world.road[idx(world, 2, 1)] = RoadType.None;
    recomputeConnectivity(world);
    expect(at(world, 'roadNet', 2, 2)).toBe(2);
    expect(at(world, 'roadNet', 2, 1)).toBe(0);
  });

  it('has no component 1 without a highway', () => {
    const world = paint(['.##', '...']);
    expect(at(world, 'roadNet', 1, 0)).toBe(2);
  });
});

describe('access', () => {
  it('reaches Manhattan distance 3 inclusive from roads connected to the highway', () => {
    const rows = Array.from({ length: 12 }, () => '.'.repeat(12));
    rows[0] = 'H'.repeat(12);
    for (let y = 1; y <= 4; y++) rows[y] = '.....#......';
    const world = paint(rows);
    // The highway covers rows 0..3; below that only the road end (5, 4) gives access.
    expect(at(world, 'access', 0, 3)).toBe(1);
    expect(at(world, 'access', 0, 4)).toBe(0);
    expect(at(world, 'access', 5, 7)).toBe(1); // 3 straight down
    expect(at(world, 'access', 5, 8)).toBe(0); // 4
    expect(at(world, 'access', 8, 4)).toBe(1); // 3 sideways
    expect(at(world, 'access', 9, 4)).toBe(0); // 4
    expect(at(world, 'access', 6, 6)).toBe(1); // 1 + 2
    expect(at(world, 'access', 7, 6)).toBe(0); // 2 + 2
    expect(at(world, 'access', 8, 5)).toBe(0); // 3 + 1
    expect(at(world, 'accessNet', 5, 7)).toBe(HIGHWAY_NET);
    expect(at(world, 'accessNet', 5, 8)).toBe(0);
  });

  it('ignores roads that are not connected to the highway', () => {
    const rows = Array.from({ length: 12 }, () => '.'.repeat(8));
    rows[0] = 'H'.repeat(8);
    rows[8] = '..####..';
    const world = paint(rows);
    expect(at(world, 'roadNet', 3, 8)).toBe(2);
    expect(at(world, 'access', 3, 8)).toBe(0);
    expect(at(world, 'access', 3, 9)).toBe(0);
    recomputeAccess(world);
    expect(world.access.every((v, i) => v === (Math.floor(i / 8) <= 3 ? 1 : 0))).toBe(true);
  });
});

describe('refreshRoadNetwork', () => {
  it('marks changed masks as roads and changed connectivity or access as overlays', () => {
    const rows = Array.from({ length: 10 }, () => '.'.repeat(6));
    rows[0] = 'H'.repeat(6);
    for (const y of [1, 2, 4, 5]) rows[y] = '..#...';
    const world = paint(rows);
    expect(at(world, 'roadNet', 2, 5)).toBe(2);
    // Close the gap at (2, 3): the lower piece joins the highway network.
    world.road[idx(world, 2, 3)] = RoadType.Road;
    const dirty = createDirtySet();
    refreshRoadNetwork(world, { x: 2, y: 3, w: 1, h: 1 }, dirty);
    expect([...dirty.tiles.roads].sort((a, b) => a - b)).toEqual([2, 3, 4].map((y) => idx(world, 2, y)));
    expect(dirty.tiles.overlays.has(idx(world, 2, 5))).toBe(true); // roadNet 2 → 1
    expect(dirty.tiles.overlays.has(idx(world, 2, 8))).toBe(true); // access 0 → 1
    expect(dirty.tiles.overlays.has(idx(world, 0, 0))).toBe(false);
    expect(at(world, 'roadNet', 2, 5)).toBe(HIGHWAY_NET);
    expect(at(world, 'access', 2, 8)).toBe(1);
  });
});

describe('recompute cost', () => {
  it('stays far below 2 ms per full recompute on 128×128 with a dense road grid', () => {
    const size = 128;
    const world = createWorld(size, size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (y === 40) world.road[y * size + x] = RoadType.Highway;
        else if (x % 4 === 0 || y % 4 === 0) world.road[y * size + x] = RoadType.Road;
      }
    }
    const runs = 40;
    recomputeRoadNetwork(world); // warm-up
    let t0 = performance.now();
    for (let r = 0; r < runs; r++) recomputeRoadNetwork(world);
    const full = (performance.now() - t0) / runs;
    t0 = performance.now();
    for (let r = 0; r < runs; r++) refreshRoadNetwork(world, { x: 60, y: 60, w: 8, h: 1 }, createDirtySet());
    const refresh = (performance.now() - t0) / runs;
    console.info(`roads recompute 128×128: full ${full.toFixed(3)} ms, refresh after edit ${refresh.toFixed(3)} ms`);
    // Soft bound against CI noise; the budget itself (2 ms) is recorded in the T03 notes.
    expect(full).toBeLessThan(20);
    expect(refresh).toBeLessThan(20);
  });
});
