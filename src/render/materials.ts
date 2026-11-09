// Shared materials, cached per scene. Every extra material costs a draw call per chunk, so the
// ground and the buildings share one vertex-colour material (ARCHITECTURE §7).

import type { Material } from '@babylonjs/core/Materials/material';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import type { Scene } from '@babylonjs/core/scene';

const caches = new WeakMap<Scene, Map<string, Material>>();

function cached<T extends Material>(scene: Scene, key: string, create: () => T): T {
  let cache = caches.get(scene);
  if (!cache) {
    cache = new Map();
    caches.set(scene, cache);
    scene.onDisposeObservable.addOnce(() => caches.delete(scene));
  }
  const hit = cache.get(key);
  if (hit) return hit as T;
  const material = create();
  cache.set(key, material);
  material.onDisposeObservable.addOnce(() => cache.delete(key));
  return material;
}

/** Lit material for meshes with per-vertex colours (ground, buildings); almost no specular. */
export function vertexColorMaterial(scene: Scene): StandardMaterial {
  return cached(scene, 'vertex-color', () => {
    const m = new StandardMaterial('vertex-color', scene);
    m.diffuseColor = Color3.White();
    m.specularColor = new Color3(0.05, 0.05, 0.05);
    return m;
  });
}

/**
 * Vertex colours as they are, no lighting (the land around the map, T18): looks like the lit
 * material on flat ground in full sun, where the summed light is clamped at 1, but costs far less
 * per pixel over a large part of the screen.
 */
export function unlitVertexColorMaterial(scene: Scene): StandardMaterial {
  return cached(scene, 'vertex-color-unlit', () => {
    const m = new StandardMaterial('vertex-color-unlit', scene);
    m.disableLighting = true;
    m.emissiveColor = Color3.White();
    m.diffuseColor = Color3.Black();
    m.specularColor = Color3.Black();
    return m;
  });
}

/**
 * Unlit flat colour for helpers drawn just above the ground (hover frame, previews). A negative
 * depth offset keeps them on top of the surface they lie on without lifting them visibly.
 */
export function overlayMaterial(scene: Scene, key: string, color: Color3, alpha = 1): StandardMaterial {
  return cached(scene, `overlay:${key}`, () => {
    const m = new StandardMaterial(`overlay-${key}`, scene);
    m.disableLighting = true;
    m.emissiveColor = color;
    m.diffuseColor = Color3.Black();
    m.specularColor = Color3.Black();
    m.alpha = alpha;
    m.backFaceCulling = false;
    m.zOffset = -1;
    m.zOffsetUnits = -4;
    return m;
  });
}
