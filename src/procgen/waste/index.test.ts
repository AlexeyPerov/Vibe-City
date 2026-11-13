import { describe, expect, it } from 'vitest';
import { meshBounds, triangleCount, type MeshData } from '../mesh-data.ts';
import {
  FENCE,
  FENCE_HEIGHT,
  LANDFILL_STAGE_FILL,
  landfillFence,
  landfillHeap,
  landfillStage,
  litterMesh,
  pileMesh,
  WASTE_LEVELS,
  WASTE_VARIANTS,
  type LandfillStage,
} from './index.ts';

const STAGES: readonly LandfillStage[] = [1, 2, 3, 4];

function bytes(m: MeshData): number[] {
  return [...m.positions, ...m.colors, ...m.indices];
}

function wellFormed(m: MeshData): void {
  const vertices = m.positions.length / 3;
  expect(m.colors.length).toBe(vertices * 4);
  expect(m.indices.every((i) => i < vertices)).toBe(true);
  expect(m.colors.every((c) => c >= 0 && c <= 1)).toBe(true);
  expect(m.positions.every(Number.isFinite)).toBe(true);
}

describe('landfillStage', () => {
  it('is 0 only when empty, then follows the fill: under 25%, 25–60%, under 100%, full', () => {
    const cap = 2500;
    expect(landfillStage(0, cap)).toBe(0);
    expect(landfillStage(1, cap)).toBe(1);
    expect(landfillStage(cap * LANDFILL_STAGE_FILL[0] - 1, cap)).toBe(1);
    expect(landfillStage(cap * 0.25, cap)).toBe(2);
    expect(landfillStage(cap * 0.5, cap)).toBe(2);
    expect(landfillStage(cap * 0.6, cap)).toBe(3);
    expect(landfillStage(cap - 1, cap)).toBe(3);
    expect(landfillStage(cap, cap)).toBe(4);
    // Monotonic in the mass.
    let last = 0;
    for (let m = 0; m <= cap; m += 25) {
      const s = landfillStage(m, cap);
      expect(s).toBeGreaterThanOrEqual(last);
      last = s;
    }
  });
});

describe('landfill meshes', () => {
  it('grow with the stage, stay in the tile and are deterministic', () => {
    let lastHeight = 0;
    let lastTris = 0;
    for (const stage of STAGES) {
      const m = landfillHeap(stage, 1);
      wellFormed(m);
      const { min, max } = meshBounds(m);
      expect(min[0]).toBeGreaterThanOrEqual(0.05);
      expect(min[2]).toBeGreaterThanOrEqual(0.05);
      expect(max[0]).toBeLessThanOrEqual(0.95);
      expect(max[2]).toBeLessThanOrEqual(0.95);
      expect(max[1]).toBeGreaterThan(lastHeight);
      expect(triangleCount(m)).toBeGreaterThan(lastTris);
      expect(triangleCount(m)).toBeLessThanOrEqual(450);
      lastHeight = max[1];
      lastTris = triangleCount(m);
      expect(bytes(landfillHeap(stage, 1))).toEqual(bytes(m));
      expect(bytes(landfillHeap(stage, 2))).not.toEqual(bytes(m));
    }
    // A full heap rises over the fence; an empty tile has nothing.
    expect(meshBounds(landfillHeap(4, 0)).max[1]).toBeGreaterThan(FENCE_HEIGHT);
    expect(triangleCount(landfillHeap(0, 0))).toBe(0);
  });

  it('fences only the sides asked for, with a gate gap', () => {
    expect(triangleCount(landfillFence(0, 0))).toBe(0);
    const one = triangleCount(landfillFence(FENCE.N, 0));
    expect(triangleCount(landfillFence(FENCE.N | FENCE.E, 0))).toBe(2 * one);
    const all = landfillFence(FENCE.N | FENCE.E | FENCE.S | FENCE.W, 0);
    const { min, max } = meshBounds(all);
    expect(min[0]).toBeGreaterThanOrEqual(0);
    expect(max[0]).toBeLessThanOrEqual(1);
    expect(max[1]).toBeLessThanOrEqual(FENCE_HEIGHT + 0.02);
    // A gate splits the side in two runs with posts of their own.
    expect(triangleCount(landfillFence(FENCE.N, FENCE.N))).toBeGreaterThan(one);
    // Nothing in the middle of the gated side.
    const gated = landfillFence(FENCE.N, FENCE.N);
    for (let i = 0; i < gated.positions.length; i += 3) {
      const x = gated.positions[i]!;
      expect(x < 0.35 || x > 0.65).toBe(true);
    }
  });
});

describe('litter and piles', () => {
  it('are aggregated: a fixed small cluster per level, bigger with the level, never per unit', () => {
    for (const size of [1, 2] as const) {
      let last = 0;
      for (const level of WASTE_LEVELS) {
        for (let v = 0; v < WASTE_VARIANTS; v++) {
          const m = litterMesh(level, v, size);
          wellFormed(m);
          const { min, max } = meshBounds(m);
          // At the building's front (−Z) right corner, inside the footprint margin.
          expect(min[0]).toBeGreaterThanOrEqual(0.05);
          expect(max[0]).toBeLessThanOrEqual(size - 0.05);
          expect(min[2]).toBeGreaterThanOrEqual(0.05);
          expect(max[2]).toBeLessThanOrEqual(0.3);
          expect(max[1]).toBeLessThan(0.11);
          expect(triangleCount(m)).toBeLessThanOrEqual(160);
        }
        const tris = triangleCount(litterMesh(level, 0, size));
        expect(tris).toBeGreaterThan(last);
        last = tris;
      }
    }
    expect(triangleCount(litterMesh(0, 0, 1))).toBe(0);
    let last = 0;
    for (const level of WASTE_LEVELS) {
      const m = pileMesh(level, 1);
      wellFormed(m);
      const { min, max } = meshBounds(m);
      expect(min[0]).toBeGreaterThanOrEqual(0.05);
      expect(max[0]).toBeLessThanOrEqual(0.95);
      expect(max[1]).toBeLessThan(0.15);
      expect(triangleCount(m)).toBeGreaterThan(last);
      expect(triangleCount(m)).toBeLessThanOrEqual(220);
      last = triangleCount(m);
    }
  });
});
