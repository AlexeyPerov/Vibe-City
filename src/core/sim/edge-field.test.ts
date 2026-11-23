import { describe, expect, it } from 'vitest';
import { edgeDistance, edgeFalloff, edgeSourceBox, kernelOf, stampEdgeSource } from './edge-field.ts';

describe('edge falloff (GAME_DESIGN proto-3 §8–§9, P3-08)', () => {
  it('1 on the footprint, linear from its edge, 0 at the radius and beyond', () => {
    expect(edgeFalloff(0, 16)).toBe(1);
    expect(edgeFalloff(4, 16)).toBe(0.75);
    expect(edgeFalloff(16, 16)).toBe(0);
    expect(edgeFalloff(20, 16)).toBe(0);
    expect(edgeFalloff(0, 0)).toBe(1); // a footprint-only source
    expect(edgeFalloff(1, 0)).toBe(0);
  });

  it('distance: Euclidean between tile centres from the nearest footprint tile', () => {
    const plant = { x: 10, y: 10, w: 4, h: 4 };
    expect(edgeDistance(plant, 12, 11)).toBe(0);
    expect(edgeDistance(plant, 14, 12)).toBe(1); // next to the east edge
    expect(edgeDistance(plant, 9, 10)).toBe(1);
    expect(edgeDistance(plant, 14, 14)).toBeCloseTo(Math.SQRT2); // diagonally off a corner
    expect(edgeDistance(plant, 16, 17)).toBe(5); // 3-4-5 off the south-east corner
  });

  it('the kernel of a shape is computed once and reaches ceil(radius) − 1 tiles beyond the footprint', () => {
    const k = kernelOf(2, 3, 4);
    expect(kernelOf(2, 3, 4)).toBe(k);
    expect(k.reach).toBe(3);
    expect(k.cols).toBe(2 + 2 * 3);
    expect(kernelOf(1, 1, 0.5).reach).toBe(0);
  });
});

describe('stampEdgeSource', () => {
  it('adds strength × share to the tiles it reaches, nothing at the radius, clipped at the map edge', () => {
    const width = 20;
    const height = 20;
    const acc = new Float64Array(width * height);
    stampEdgeSource(width, height, acc, { x: 0, y: 5, w: 2, h: 2 }, 100, 4);
    const at = (x: number, y: number): number => acc[y * width + x]!;
    expect(at(0, 5)).toBe(100);
    expect(at(1, 6)).toBe(100);
    expect(at(2, 5)).toBe(75);
    expect(at(4, 6)).toBe(25);
    expect(at(5, 6)).toBe(0); // 4 tiles from the edge
    expect(at(0, 2)).toBe(25);
    expect(at(0, 1)).toBe(0);
    // A second source adds up; a negative one takes away.
    stampEdgeSource(width, height, acc, { x: 3, y: 5, w: 1, h: 1 }, -10, 2);
    expect(at(3, 5)).toBe(50 - 10);
    expect(at(4, 5)).toBe(25 - 5);
  });

  it('the box of a source is its footprint grown by the reach, clipped to the map', () => {
    expect(edgeSourceBox({ x: 0, y: 5, w: 2, h: 2 }, 4, 20, 20)).toEqual({ x0: 0, y0: 2, x1: 4, y1: 9 });
    expect(edgeSourceBox({ x: 18, y: 18, w: 2, h: 2 }, 16, 20, 20)).toEqual({ x0: 3, y0: 3, x1: 19, y1: 19 });
  });
});
