import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import { Scene } from '@babylonjs/core/scene';
import { describe, expect, it } from 'vitest';
import { DECOR_TEMPLATES, decorMatrix, type DecorInstance } from '../procgen/decor/index.ts';
import { createLighting } from '../render/lighting.ts';
import { vertexColorMaterial } from '../render/materials.ts';
import { buildDecorScene } from './decor.ts';
import { layoutDecor } from './decor-layout.ts';

describe('decor in Babylon', () => {
  it('decorMatrix equals Matrix.Compose(scale, rotation about Y, translation)', () => {
    const cases: DecorInstance[] = [
      { template: 'tree-spruce', x: 3.25, y: 0, z: 9.5, rotation: 0.7, scaleXZ: 1.1, scaleY: 0.88 },
      { template: 'street-lamp', x: 10.07, y: 0, z: 4.5, rotation: -Math.PI / 2, scaleXZ: 1, scaleY: 1 },
      { template: 'bush-round', x: 0.4, y: 0, z: 63.6, rotation: 5.9, scaleXZ: 0.86, scaleY: 1.14 },
    ];
    for (const d of cases) {
      const ours = new Float32Array(16);
      decorMatrix(d, ours);
      const theirs = Matrix.Compose(
        new Vector3(d.scaleXZ, d.scaleY, d.scaleXZ),
        Quaternion.RotationAxis(Vector3.Up(), d.rotation),
        new Vector3(d.x, d.y, d.z),
      ).asArray();
      for (let i = 0; i < 16; i++) expect(ours[i], `${d.template} [${i}]`).toBeCloseTo(theirs[i]!, 5);
    }
  });

  it('uses the winding Babylon expects for every template', () => {
    for (const t of DECOR_TEMPLATES) {
      const computed: number[] = [];
      VertexData.ComputeNormals(t.meshData.positions, t.meshData.indices, computed);
      const n = t.meshData.normals;
      for (let i = 0; i < n.length; i += 3) {
        expect(n[i]! * computed[i]! + n[i + 1]! * computed[i + 1]! + n[i + 2]! * computed[i + 2]!, t.id).toBeGreaterThan(0.99);
      }
    }
  });

  it('draws one thin-instanced host per template, all casting shadows', () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const lighting = createLighting(scene);
    const layout = layoutDecor(3);
    const built = buildDecorScene(layout, scene, vertexColorMaterial(scene), lighting.shadows);
    const hosts = built.meshes.filter((m) => m.name.startsWith('decor-') && m.thinInstanceCount > 0);
    expect(hosts.map((m) => m.name.slice('decor-'.length)).sort()).toEqual(DECOR_TEMPLATES.map((t) => t.id).sort());
    expect(hosts.reduce((s, m) => s + m.thinInstanceCount, 0)).toBe(layout.instances.length);
    expect(built.instances).toBe(layout.instances.length);
    expect(built.buildings).toBe(layout.buildings.length);
    const casters = lighting.shadows.getShadowMap()!.renderList!;
    for (const m of built.meshes.filter((m) => m.name !== 'decor-ground')) expect(casters).toContain(m);
    // The bounding box follows the instances, so a host is not culled by its template's own bounds.
    const spruce = hosts.find((m) => m.name === 'decor-tree-spruce') as Mesh;
    const xs = layout.instances.filter((d) => d.template === 'tree-spruce').map((d) => d.x);
    const box = spruce.getBoundingInfo().boundingBox;
    expect(box.minimumWorld.x).toBeLessThanOrEqual(Math.min(...xs));
    expect(box.maximumWorld.x).toBeGreaterThanOrEqual(Math.max(...xs));
    // Section height covers the tallest tree instance (camera fit).
    const tallest = Math.max(...layout.instances.map((d) => DECOR_TEMPLATES.find((t) => t.id === d.template)!.height * d.scaleY));
    expect(built.height).toBeGreaterThanOrEqual(tallest);
    engine.dispose();
  });
});
