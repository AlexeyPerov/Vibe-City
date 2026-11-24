import { describe, expect, it } from 'vitest';
import { placeableSpec } from '../core/config/civic.ts';
import { CIVIC_KINDS, UTILITY_KINDS } from '../procgen/buildings/index.ts';
import { civicKindsOf, DEFAULT_OPTIONS, formatOptions, layoutBounds, layoutGallery, parseOptions, type GalleryOptions } from './layout.ts';

function layout(partial: Partial<GalleryOptions>) {
  return layoutGallery({ ...DEFAULT_OPTIONS, ...partial });
}

describe('gallery layout', () => {
  it('shows every zone tier and a utility per stage band in the overview', () => {
    const { rows, captions } = layout({});
    expect(rows).toHaveLength(3 * 4 + 4);
    for (const row of rows) expect(row.items).toHaveLength(DEFAULT_OPTIONS.perRow);
    const kinds = new Set(rows.flatMap((r) => r.items.map((i) => i.key.kind)));
    expect(kinds).toEqual(new Set(['R', 'C', 'I', 'water_pump', 'water_tower', 'wind_turbine', 'coal_plant']));
    expect(captions.filter((c) => c.kind === 'group').map((c) => c.text)).toEqual(['Residential', 'Commercial', 'Industrial', 'Utility']);
  });

  it('never overlaps two footprints', () => {
    for (const options of [
      {},
      { state: 'all' as const },
      { tier: 2 as const },
      { zone: 'utility' as const, state: 'all' as const },
      { zone: 'civic' as const, state: 'all' as const },
      { zone: 'parks' as const, state: 'all' as const },
    ]) {
      const items = layout(options).rows.flatMap((r) => r.items);
      for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          const a = items[i]!;
          const b = items[j]!;
          const apart = a.x + a.key.w <= b.x || b.x + b.key.w <= a.x || a.z + a.key.h <= b.z || b.z + b.key.h <= a.z;
          expect(apart).toBe(true);
        }
      }
    }
  });

  it('puts taller rows behind lower ones', () => {
    const rows = layout({}).rows;
    // Depth into the screen grows along (-1, 0, 1).
    const depth = (r: (typeof rows)[number]) => (r.items[0]!.z - r.items[0]!.x) / 2;
    for (const a of rows) for (const b of rows) if (depth(a) > depth(b) + 1e-9) expect(a.height).toBeGreaterThanOrEqual(b.height - 0.6);
  });

  it('stacks zones as rows for a single stage, and leaves service buildings out', () => {
    const { rows, captions } = layout({ tier: 3 });
    expect(rows).toHaveLength(3);
    expect(captions.map((c) => c.text).sort()).toEqual(['Commercial · Stage 3', 'Industrial · Stage 3', 'Residential · Stage 3']);
  });

  it('filters by zone and state, and offsets the variants', () => {
    expect(layout({ zone: 'utility' }).rows).toHaveLength(UTILITY_KINDS.length);
    const all = layout({ zone: 'C', state: 'all', offset: 40 });
    expect(all.rows).toHaveLength(4 * 3);
    expect(new Set(all.rows.flatMap((r) => r.items.map((i) => i.key.state)))).toEqual(new Set(['active', 'construction', 'abandoned']));
    expect(all.rows[0]!.items.map((i) => i.key.variant)).toEqual([40, 41, 42, 43, 44, 45]);
  });

  it('bounds cover every footprint and the tallest building', () => {
    const l = layout({});
    const { min, max } = layoutBounds(l);
    for (const row of l.rows) {
      for (const it of row.items) {
        expect(it.x).toBeGreaterThanOrEqual(min[0]);
        expect(it.z + it.key.h).toBeLessThanOrEqual(max[2]);
      }
      expect(row.height).toBeLessThanOrEqual(max[1]);
    }
  });

  it('round-trips options through the query string and ignores junk', () => {
    const o: GalleryOptions = { zone: 'I', tier: 'large', state: 'abandoned', offset: 12, perRow: 4 };
    expect(parseOptions(formatOptions(o))).toEqual(o);
    expect(parseOptions('?zone=X&tier=9&state=burning&offset=-3&perRow=999')).toEqual(DEFAULT_OPTIONS);
    expect(parseOptions('?tier=2').tier).toBe(2);
    expect(parseOptions('?zone=decor').zone).toBe('decor');
  });

  it('leaves buildings out of the decor section (decor-layout.ts draws it)', () => {
    expect(layout({ zone: 'decor' }).rows).toEqual([]);
  });
});

describe('civic, parks and utility sections (P2-08, P3-00)', () => {
  it('one row per kind at its catalog footprint, finished and under construction with "all"', () => {
    const civic = layoutGallery({ ...DEFAULT_OPTIONS, zone: 'civic', state: 'all', perRow: 3 });
    const parks = layoutGallery({ ...DEFAULT_OPTIONS, zone: 'parks', state: 'all', perRow: 3 });
    const utility = layoutGallery({ ...DEFAULT_OPTIONS, zone: 'utility', perRow: 3 });
    expect(civic.rows).toHaveLength(civicKindsOf('civic').length * 2);
    // Parks: finished, run down (P3-12) and under construction.
    expect(parks.rows).toHaveLength(civicKindsOf('parks').length * 3);
    expect(parks.rows.filter((r) => r.items[0]!.key.neglected).length).toBe(civicKindsOf('parks').length);
    const worn = layoutGallery({ ...DEFAULT_OPTIONS, zone: 'parks', state: 'neglected', perRow: 2 });
    expect(worn.rows.every((r) => r.items.every((it) => it.key.neglected && it.key.state === 'active'))).toBe(true);
    // Elsewhere "run-down" shows the buildings finished.
    expect(layoutGallery({ ...DEFAULT_OPTIONS, zone: 'civic', state: 'neglected', perRow: 1 }).rows.every((r) => r.items.every((it) => !it.key.neglected))).toBe(true);
    expect(layoutGallery({ ...DEFAULT_OPTIONS, zone: 'R', state: 'neglected', perRow: 1 }).rows.every((r) => r.items.every((it) => it.key.state === 'active'))).toBe(true);
    expect(parseOptions('?state=neglected').state).toBe('neglected');
    expect(parseOptions('?zone=states').zone).toBe('states');
    const kindsOf = (l: typeof civic): string[] => [...new Set(l.rows.flatMap((r) => r.items.map((it) => it.key.kind)))].sort();
    // Every civic kind is in exactly one section: civic, parks, or waste (the waste section draws those).
    expect([...kindsOf(civic), ...kindsOf(parks), ...civicKindsOf('waste')].sort()).toEqual([...CIVIC_KINDS].sort());
    expect(civicKindsOf('waste').sort()).toEqual(['recycling_center', 'waste_to_energy']);
    expect(kindsOf(utility)).toEqual([...UTILITY_KINDS].sort());
    for (const l of [civic, parks, utility]) {
      for (const row of l.rows) {
        for (const it of row.items) {
          expect(it.key.state).not.toBe('abandoned');
          const { w, h } = placeableSpec(it.key.kind as (typeof CIVIC_KINDS)[number]);
          expect([it.key.w, it.key.h]).toEqual([w, h]);
        }
      }
    }
    expect(parseOptions('?zone=civic').zone).toBe('civic');
    expect(parseOptions('?zone=parks').zone).toBe('parks');
    expect(parseOptions('?zone=waste').zone).toBe('waste');
    // The overview keeps to zones and a few utilities.
    const overview = layoutGallery(DEFAULT_OPTIONS);
    expect(overview.rows.some((r) => r.items.some((it) => (CIVIC_KINDS as readonly string[]).includes(it.key.kind)))).toBe(false);
  });
});
