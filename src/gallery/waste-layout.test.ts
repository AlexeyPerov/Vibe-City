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
