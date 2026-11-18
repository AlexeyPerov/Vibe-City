import { describe, expect, it } from 'vitest';
import { layoutWaste, partsHeight, WASTE_BUDGET, wasteViewPoints } from './waste-layout.ts';

describe('waste section layout (P2-08)', () => {
  it('shows every landfill stage, litter level, pile level and burnt-out buildings within budget', () => {
    const layout = layoutWaste(0);
    expect(layout.overBudget).toBe(0);
    const names = layout.labels.map((l) => l.first);
    for (const stage of ['empty', 'under 25%', '25–60%', '60–99%', 'full']) expect(names).toContain(`landfill · ${stage}`);
    for (const level of [1, 2, 3]) {
      expect(names).toContain(`litter L${level} · 1×1`);
      expect(names).toContain(`litter L${level} · 2×2`);
      expect(names).toContain(`street pile L${level}`);
    }
    expect(names.filter((n) => n === 'burnt out')).toHaveLength(4);
    expect(layout.buildings.filter((b) => b.key.burnt)).toHaveLength(4);
    expect(layout.tiles.filter((t) => t.kind === 'landfill')).toHaveLength(5 * 4);
    expect(Object.values(WASTE_BUDGET).every((b) => b > 0)).toBe(true);
    expect(partsHeight(layout)).toBeGreaterThan(0.1);
    expect(wasteViewPoints(layout, 1).length).toBeGreaterThan(layout.tiles.length);
    // The waste plants of proto-3 at their footprints, finished and under construction.
    const plants = layout.buildings.filter((b) => b.key.kind === 'recycling_center' || b.key.kind === 'waste_to_energy');
    expect(plants.map((b) => `${b.key.kind} ${b.key.w}x${b.key.h} ${b.key.state}`)).toEqual([
      'recycling_center 3x2 active',
      'recycling_center 3x2 construction',
      'waste_to_energy 4x4 active',
      'waste_to_energy 4x4 construction',
    ]);
  });

  it('never overlaps two building footprints', () => {
    const items = layoutWaste(2).buildings;
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i]!;
        const b = items[j]!;
        const apart = a.x + a.key.w <= b.x || b.x + b.key.w <= a.x || a.z + a.key.h <= b.z || b.z + b.key.h <= a.z;
        expect(apart, `${a.key.kind} / ${b.key.kind}`).toBe(true);
      }
    }
  });

  it('never overlaps two tiles', () => {
    const seen = new Set<string>();
    for (const t of layoutWaste(3).tiles) {
      const key = `${t.x},${t.z}`;
      expect(seen.has(key), key).toBe(false);
      seen.add(key);
    }
  });
});
