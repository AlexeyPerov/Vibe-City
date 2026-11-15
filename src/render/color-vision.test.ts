import { describe, expect, it } from 'vitest';
import { deltaE2000, overScene, paletteFailures, rgbOf, samePatternPairs, simulate, toLab, visionDistance, type Rgb } from './color-vision.ts';

const to255 = (rgb: Rgb): number[] => rgb.map((c) => Math.round(c * 255));

describe('CIEDE2000', () => {
  it('matches the test data of Sharma, Wu & Dalal (2005)', () => {
    const cases: [Rgb, Rgb, number][] = [
      [[50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
      [[50, -1.3802, -84.2814], [50, 0, -82.7485], 1.0],
      [[50, 2.5, 0], [73, 25, -18], 27.1492],
      [[50, 2.5, 0], [50, 3.2592, 0.335], 1.0],
      [[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
      [[22.7233, 20.0904, -46.694], [23.0331, 14.973, -42.5619], 2.0373],
      [[90.8027, -2.0831, 1.441], [91.1528, -1.6435, 0.0447], 1.4441],
    ];
    for (const [a, b, expected] of cases) {
      expect(deltaE2000(a, b)).toBeCloseTo(expected, 4);
      expect(deltaE2000(b, a)).toBeCloseTo(expected, 4);
    }
  });

  it('CIELAB of sRGB primaries and white (D65)', () => {
    const white = toLab([1, 1, 1]);
    expect(white[0]).toBeCloseTo(100, 2);
    expect(Math.abs(white[1]) + Math.abs(white[2])).toBeLessThan(0.01);
    const red = toLab(rgbOf(0xff0000));
    expect(red[0]).toBeCloseTo(53.24, 1);
    expect(red[1]).toBeCloseTo(80.09, 1);
    expect(red[2]).toBeCloseTo(67.2, 1);
  });
});

describe('colour vision simulation (Machado et al. 2009, severity 1)', () => {
  it('keeps greys and leaves normal vision alone', () => {
    for (const v of ['protanopia', 'deuteranopia', 'tritanopia'] as const) {
      for (const g of [0, 0.3, 0.7, 1]) {
        const out = simulate([g, g, g], v);
        for (const c of out) expect(c).toBeCloseTo(g, 2);
      }
    }
    expect(simulate([0.2, 0.4, 0.6], 'normal')).toEqual([0.2, 0.4, 0.6]);
  });

  it('red and green collapse for protanopes and deuteranopes, not for tritanopes; blue and yellow the other way', () => {
    // The pair the old maps relied on: green 0x3ccf6e "served" and red 0xf0483e "out of reach".
    const green = rgbOf(0x3ccf6e);
    const red = rgbOf(0xf0483e);
    expect(visionDistance(green, red, 'normal')).toBeGreaterThan(50);
    expect(visionDistance(green, red, 'deuteranopia')).toBeLessThan(12);
    expect(visionDistance(green, red, 'tritanopia')).toBeGreaterThan(30);
    expect(visionDistance(rgbOf(0x3aa7f0), rgbOf(0xffbf2e), 'deuteranopia')).toBeGreaterThan(40);
    // Pure red: dark olive for a protanope (reference values of the matrix).
    expect(to255(simulate(rgbOf(0xff0000), 'protanopia'))).toEqual([109, 95, 0]);
    expect(to255(simulate(rgbOf(0xff0000), 'deuteranopia'))).toEqual([163, 144, 0]);
  });

  it('a tint over the scene: alpha of the tint plus the dimmed rest', () => {
    const out = overScene([1, 0, 0], 0.6, [0.5, 0.5, 0.5], 0.7);
    expect(out[0]).toBeCloseTo(0.6 + 0.4 * 0.35);
    expect(out[1]).toBeCloseTo(0.4 * 0.35);
  });

  it('palette pairs: states with different patterns are not compared; failures name the pair and the vision', () => {
    const states = [
      { key: 'green', color: rgbOf(0x3ccf6e), alpha: 0.6, pattern: 'none' },
      { key: 'red', color: rgbOf(0xf0483e), alpha: 0.6, pattern: 'none' },
      { key: 'striped', color: rgbOf(0xf0483e), alpha: 0.6, pattern: 'stripes' },
    ];
    const pairs = samePatternPairs(states, 0.7);
    expect(new Set(pairs.map((p) => `${p.a}/${p.b}`))).toEqual(new Set(['green/red']));
    expect(pairs).toHaveLength(4);
    const failures = paletteFailures(pairs);
    expect(failures.some((f) => f.startsWith('green/red deuteranopia'))).toBe(true);
    expect(failures.some((f) => f.startsWith('green/red normal'))).toBe(false);
  });
});
