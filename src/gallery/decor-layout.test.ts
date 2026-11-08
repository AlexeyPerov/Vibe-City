import { describe, expect, it } from 'vitest';
import { RoadMask } from '../core/rules/roads.ts';
import { DECOR_IDS } from '../procgen/decor/index.ts';
import { decorViewPoints, layoutDecor } from './decor-layout.ts';

const FRONT: Record<number, [number, number]> = { 0: [0, -1], 1: [-1, 0], 2: [0, 1], 3: [1, 0] };

describe('decor gallery layout', () => {
  const layout = layoutDecor(0);

  it('shows every template and uses every template on the map', () => {
    const showcase = layout.tiles.filter((t) => t.kind === 'showcase');
    expect(showcase).toHaveLength(DECOR_IDS.length);
    expect(new Set(layout.instances.map((d) => d.template))).toEqual(new Set(DECOR_IDS));
    expect(layout.overBudget).toBe(0);
    expect(layout.labels.length).toBe(DECOR_IDS.length + 4);
    expect(layout.captions.map((c) => c.text)).toEqual(['Templates', 'Tree tiles', 'Street']);
  });

  it('never stacks two tiles on one spot', () => {
    const keys = layout.tiles.map((t) => `${t.x.toFixed(3)},${t.z.toFixed(3)}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('puts lamps on road tiles and keeps trees off roads and lots', () => {
    const at = (x: number, z: number) => layout.tiles.find((t) => x >= t.x && x < t.x + 1 && z >= t.z && z < t.z + 1);
    const lamps = layout.instances.filter((d) => d.template === 'street-lamp' && at(d.x, d.z)?.kind !== 'showcase');
    expect(lamps.length).toBeGreaterThanOrEqual(4);
    for (const lamp of lamps) expect(at(lamp.x, lamp.z)?.kind).toBe('road');
    for (const d of layout.instances.filter((i) => i.template !== 'street-lamp')) {
      expect(['grass', 'showcase']).toContain(at(d.x, d.z)?.kind);
    }
  });

  it('builds the street with all road pieces and turns every building to a road', () => {
    const roads = layout.tiles.filter((t) => t.kind === 'road');
    const pieces = new Set(roads.map((t) => [RoadMask.N, RoadMask.E, RoadMask.S, RoadMask.W].filter((b) => t.mask & b).length));
    expect(pieces).toEqual(new Set([1, 2, 3, 4]));
    const isRoad = (x: number, z: number) => roads.some((t) => Math.abs(t.x - x) < 1e-9 && Math.abs(t.z - z) < 1e-9);
    expect(layout.buildings.length).toBeGreaterThan(20);
    for (const b of layout.buildings) {
      const [dx, dz] = FRONT[b.turns]!;
      expect(isRoad(b.x + dx, b.z + dz), `${b.key.kind} at ${b.x},${b.z}`).toBe(true);
    }
  });

  it('is deterministic and reseeds trees and buildings with the seed offset', () => {
    expect(layoutDecor(0)).toEqual(layout);
    const other = layoutDecor(6);
    expect(other.tiles).toEqual(layout.tiles);
    expect(other.instances).not.toEqual(layout.instances);
    expect(other.buildings.map((b) => b.key.variant)).not.toEqual(layout.buildings.map((b) => b.key.variant));
  });

  it('frames every tile and caption', () => {
    const points = decorViewPoints(layout, 2);
    expect(points.length).toBe(layout.tiles.length * 8 + layout.captions.length * 2);
    expect(Math.max(...points.map((p) => p[1]))).toBe(2);
  });
});
