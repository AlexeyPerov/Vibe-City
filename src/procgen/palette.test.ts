import { describe, expect, it } from 'vitest';
import { abandonColor, desaturate, hex, luma, mix, PALETTES, pickScheme, shade } from './palette.ts';

function saturation(c: readonly number[]): number {
  return Math.max(...c) - Math.min(...c);
}

describe('palette', () => {
  it('parses hex colours', () => {
    expect(hex(0xff8000)).toEqual([1, 128 / 255, 0]);
  });

  it('mixes, shades and desaturates within [0, 1]', () => {
    expect(mix([0, 0, 0], [1, 1, 1], 0.25)).toEqual([0.25, 0.25, 0.25]);
    expect(shade([0.8, 0.5, 0.1], 2)).toEqual([1, 1, 0.2]);
    const grey = desaturate([1, 0, 0], 1);
    expect(grey[0]).toBeCloseTo(grey[1], 9);
    expect(grey[1]).toBeCloseTo(grey[2], 9);
  });

  it('makes abandoned colours darker and duller', () => {
    for (const c of [...PALETTES.R.walls, ...PALETTES.C.glass, ...PALETTES.I.accents]) {
      const a = abandonColor(c);
      expect(luma(a)).toBeLessThan(luma(c));
      expect(saturation(a)).toBeLessThan(saturation(c) + 1e-9);
      for (const v of a) expect(v).toBeGreaterThanOrEqual(0);
    }
  });

  it('picks a scheme deterministically from the seed', () => {
    expect(pickScheme('R', 42)).toEqual(pickScheme('R', 42));
    const schemes = new Set(Array.from({ length: 24 }, (_, i) => JSON.stringify(pickScheme('C', i))));
    expect(schemes.size).toBeGreaterThan(12);
  });

  it('keeps every palette colour in range', () => {
    for (const p of Object.values(PALETTES)) {
      for (const list of Object.values(p)) for (const c of list) for (const v of c) expect(v >= 0 && v <= 1).toBe(true);
    }
  });
});
