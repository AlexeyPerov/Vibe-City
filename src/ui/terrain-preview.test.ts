import { describe, expect, it } from 'vitest';
import { BALANCE } from '../core/config/balance.ts';
import { createNewGame } from '../core/state.ts';
import { MAP_PRESETS, RoadType } from '../core/types.ts';
import { previewWorld, terrainPreviewPixels } from './terrain-preview.ts';

describe('the New city map preview (P5-01)', () => {
  it('is the map the city gets, for every preset', () => {
    for (const preset of MAP_PRESETS) {
      const world = previewWorld(5, 32, preset);
      const state = createNewGame({ seed: 5, size: 32, preset });
      expect(world.elevation).toEqual(state.world.elevation);
      expect(world.road).toEqual(state.world.road);
      expect(world.tree).toEqual(state.world.tree);
    }
  });

  it('one opaque pixel a tile: water bluer than land, the highway grey', () => {
    const world = previewWorld(2, 32, 'river');
    const pixels = terrainPreviewPixels(world, BALANCE.terrain.waterLevel.river);
    expect(pixels).toHaveLength(32 * 32 * 4);
    let water = -1;
    let land = -1;
    let highway = -1;
    for (let i = 0; i < 32 * 32; i++) {
      expect(pixels[i * 4 + 3]).toBe(255);
      if (world.road[i] === RoadType.Highway) highway = i;
      else if ((world.elevation[i] ?? 0) < BALANCE.terrain.waterLevel.river) water = i;
      else land = i;
    }
    expect(water).toBeGreaterThanOrEqual(0);
    const blue = (i: number): number => (pixels[i * 4 + 2] ?? 0) - (pixels[i * 4 + 1] ?? 0);
    expect(blue(water)).toBeGreaterThan(blue(land));
    expect([pixels[highway * 4], pixels[highway * 4 + 1], pixels[highway * 4 + 2]]).toEqual([70, 72, 78]);
  });
});
