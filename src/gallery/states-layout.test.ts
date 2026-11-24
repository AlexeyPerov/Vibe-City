import { describe, expect, it } from 'vitest';
import { placeableSpec } from '../core/config/civic.ts';
import { isPlaceableKind } from '../core/types.ts';
import { MARKER_KINDS } from '../render/facility-status.ts';
import { layoutStates, SIGN_NAMES, statesViewPoints } from './states-layout.ts';

describe('states section layout (P3-12)', () => {
  it('shows every marker (the strike over each striking department), lit and dark buildings, smoke and run-down parks', () => {
    const layout = layoutStates(0);
    const signs = layout.signs.map((s) => s.sign);
    for (const kind of MARKER_KINDS) expect(signs, kind).toContain(kind);
    expect(signs.filter((s) => s === 'dark')).toHaveLength(4);
    // The strike over a building of each of the four departments.
    const striking = layout.signs.filter((s) => s.sign === 'strike').map((s) => layout.buildings[s.building]!.key.kind);
    expect(striking.map((k) => placeableSpec(k as 'police_station').role).sort()).toEqual(['education', 'fire', 'health', 'police']);
    // Dark badges stand on zone buildings, pins on civic ones.
    for (const s of layout.signs) {
      const kind = layout.buildings[s.building]!.key.kind;
      expect(s.sign === 'dark' ? ['R', 'C', 'I'].includes(kind) : isPlaceableKind(kind), `${s.sign} on ${kind}`).toBe(true);
    }
    // Every smoking kind, the gas plant with two stacks; every stack over its building's footprint.
    expect(layout.stacks.map((s) => s.kind)).toEqual(['gas_plant', 'gas_plant', 'coal_plant', 'oil_plant', 'waste_to_energy']);
    for (const s of layout.stacks) {
      const b = layout.buildings.find((x) => x.key.kind === s.kind)!;
      expect(s.x).toBeGreaterThan(b.x);
      expect(s.x).toBeLessThan(b.x + b.key.w);
      expect(s.z).toBeGreaterThan(b.z);
      expect(s.z).toBeLessThan(b.z + b.key.h);
    }
    expect(layout.buildings.filter((b) => b.key.neglected)).toHaveLength(5);
    expect(layout.labels.map((l) => l.first)).toEqual(expect.arrayContaining([SIGN_NAMES.strike, SIGN_NAMES.dark, 'run-down', 'kept']));
    expect(statesViewPoints(layout, 2).length).toBeGreaterThan(layout.buildings.length * 4);
  });

  it('keeps every placed kind at its catalog footprint and never overlaps two buildings', () => {
    const items = layoutStates(3).buildings;
    for (const { key } of items) {
      if (!isPlaceableKind(key.kind)) continue;
      const { w, h } = placeableSpec(key.kind);
      expect([key.w, key.h], key.kind).toEqual([w, h]);
    }
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i]!;
        const b = items[j]!;
        const apart = a.x + a.key.w <= b.x || b.x + b.key.w <= a.x || a.z + a.key.h <= b.z || b.z + b.key.h <= a.z;
        expect(apart, `${a.key.kind} / ${b.key.kind}`).toBe(true);
      }
    }
  });
});
