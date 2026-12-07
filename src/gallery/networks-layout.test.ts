import { describe, expect, it } from 'vitest';
import { placeableSpec } from '../core/config/civic.ts';
import type { GameState } from '../core/state.ts';
import { generateBuilding, heightLimit, triangleBudget } from '../procgen/buildings/index.ts';
import { meshBounds, triangleCount } from '../procgen/mesh-data.ts';
import { buildNetworksChunk, spansFrom } from '../render/chunks/networks.ts';
import { buildUnderground } from '../render/underground.ts';
import { layoutNetworks, NETWORK_WORLD } from './networks-layout.ts';

describe('networks section of the gallery (P4-06)', () => {
  const layout = layoutNetworks(3);

  it('shows the power line shapes: a straight run, a corner, a T, an end by a zone and a jump over a road', () => {
    const world = layout.lines;
    // The jump: from the end at (23, 5) over the road (24..25) to (26, 5).
    expect(spansFrom(world, 23, 5)).toEqual([{ from: [23, 5], to: [26, 5], jump: true }]);
    // The end by the zone at (24, 2): no wire into the zone.
    expect(spansFrom(world, 24, 2)).toEqual([]);
    const data = buildNetworksChunk({ world, buildings: [], map: { preset: 'flat', waterLevel: 0 } } as unknown as GameState, { x: 0, y: 0, w: NETWORK_WORLD.w, h: NETWORK_WORLD.h });
    expect(data).not.toBeNull();
    expect(triangleCount(data!)).toBeGreaterThan(0);
  });

  it('shows pipes with a broken tile and a water building on the Underground view', () => {
    expect(layout.pipes.pipe.some((p) => p === 2)).toBe(true);
    const data = buildUnderground({ world: layout.pipes, buildings: layout.pipeBuildings, map: { preset: 'flat', waterLevel: 0 } } as unknown as GameState);
    expect(data).not.toBeNull();
  });

  it('every building of the bands — wear stages, ruins, craters, the treatment plant — stays in its budget and height', () => {
    const states = new Set(layout.buildings.map((b) => `${b.key.kind}:${b.key.wear ?? 0}:${b.key.ruin ?? ''}`));
    for (const want of ['coal_plant:2:', 'water_pump:1:', 'coal_plant:0:explosion', 'waste_to_energy:0:explosion', 'primary_school:0:sinkhole', 'R:0:sinkhole', 'water_treatment:0:']) {
      expect(states, want).toContain(want);
    }
    for (const { key } of layout.buildings) {
      const mesh = generateBuilding(key);
      expect(triangleCount(mesh), JSON.stringify(key)).toBeLessThanOrEqual(triangleBudget(key));
      const b = meshBounds(mesh);
      expect(b.max[1], JSON.stringify(key)).toBeLessThanOrEqual(heightLimit(key) + 1e-6);
      expect(b.min[0]).toBeGreaterThanOrEqual(-1e-6);
      expect(b.max[0]).toBeLessThanOrEqual(key.w + 1e-6);
      expect(b.max[2]).toBeLessThanOrEqual(key.h + 1e-6);
    }
    const treatment = layout.buildings.find((b) => b.key.kind === 'water_treatment')!;
    expect([treatment.key.w, treatment.key.h]).toEqual([placeableSpec('water_treatment').w, placeableSpec('water_treatment').h]);
  });

  it('a ruin keeps its shape for one seed and differs from the building', () => {
    const ruin = layout.buildings.find((b) => b.key.ruin === 'explosion')!.key;
    expect(generateBuilding(ruin)).toEqual(generateBuilding(ruin));
    expect(generateBuilding(ruin).positions).not.toEqual(generateBuilding({ ...ruin, state: 'active', ruin: undefined }).positions);
  });
});
