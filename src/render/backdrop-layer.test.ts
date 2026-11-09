import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Scene } from '@babylonjs/core/scene';
import { describe, expect, it } from 'vitest';
import { createNewGame } from '../core/state.ts';
import { BackdropLayer, boundsOf, rectsOverlap } from './backdrop-layer.ts';
import { vertexColorMaterial } from './materials.ts';

describe('BackdropLayer', () => {
  const state = createNewGame({ seed: 42, size: 64, createdAt: 'test' });

  function setup() {
    const scene = new Scene(new NullEngine());
    const layer = new BackdropLayer(scene, vertexColorMaterial(scene), state.world, state.meta.seed);
    return { scene, layer };
  }

  /** The ground a view around (x, z) sees, as a diamond like the iso camera's. */
  const view = (x: number, z: number, r: number): Vector3[] => [
    new Vector3(x - r, 0, z),
    new Vector3(x, 0, z - r),
    new Vector3(x + r, 0, z),
    new Vector3(x, 0, z + r),
  ];

  it('draws an unlit ground and four forest sides, none of them casting or receiving shadows', () => {
    const { scene, layer } = setup();
    const names = scene.meshes.map((m) => m.name).sort();
    expect(names).toEqual(['backdrop', 'backdrop-forest-0', 'backdrop-forest-1', 'backdrop-forest-2', 'backdrop-forest-3']);
    expect(scene.meshes.every((m) => !m.receiveShadows)).toBe(true);
    expect(layer.visibleForests).toBe(4);
  });

  it('hides the forest sides out of view: none in the middle of the map, one at a side, all from afar', () => {
    const { layer } = setup();
    layer.cull(view(32, 32, 14));
    expect(layer.visibleForests).toBe(0);
    layer.cull(view(2, 32, 8));
    expect(layer.visibleForests).toBe(1);
    layer.cull(view(32, 32, 80));
    expect(layer.visibleForests).toBe(4);
  });

  it('replaces its meshes for a new world', () => {
    const { scene, layer } = setup();
    layer.rebuild(createNewGame({ seed: 7, size: 32, createdAt: 'test' }).world, 7);
    expect(scene.meshes).toHaveLength(5);
    layer.dispose();
    expect(scene.meshes).toHaveLength(0);
  });

  it('overlaps boxes inclusively', () => {
    const a = boundsOf([new Vector3(0, 0, 0), new Vector3(2, 5, 2)]);
    expect(a).toEqual({ minX: 0, minZ: 0, maxX: 2, maxZ: 2 });
    expect(rectsOverlap(a, { minX: 2, minZ: 2, maxX: 3, maxZ: 3 })).toBe(true);
    expect(rectsOverlap(a, { minX: 2.1, minZ: 0, maxX: 3, maxZ: 3 })).toBe(false);
  });
});
