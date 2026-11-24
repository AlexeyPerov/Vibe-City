import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { ZoneType } from '../types.ts';
import { addMass, emptyWasteStore, MAX_STORED_MASS, totalStoredMass, wasteBounds, wasteStoreIssue, type WasteStore } from './waste-store.ts';
import { createWorld } from './world.ts';

const MONTHS_IN_1000_YEARS = 1000 * BALANCE.time.monthsPerYear;

describe('waste mass bounds (P2-00)', () => {
  it('generation upper bounds on 256×256 leave the integer types far from overflow', () => {
    const b = wasteBounds(256);
    // Densest tile: 2×2 R holds 55 residents a tile; I stage 3 / 2×2 the most waste per job.
    expect(b.capacityPerTile).toBe(55);
    expect(b.perTileMonth).toBeCloseTo(3.6);
    expect(b.perBuildingMonth).toBeCloseTo(14.4);
    expect(b.cityMonth).toBeCloseTo(3.6 * 65536);
    // A backlog nobody ever collects, for a thousand years, still fits one Uint32 field.
    expect(b.perBuildingMonth * MONTHS_IN_1000_YEARS).toBeLessThan(MAX_STORED_MASS / 1000);
    // Everything the largest city generates in a thousand years fits Uint32 and is a safe integer.
    expect(b.cityMonth * MONTHS_IN_1000_YEARS).toBeLessThan(MAX_STORED_MASS);
    expect(b.cityMonth * MONTHS_IN_1000_YEARS * 1000).toBeLessThan(Number.MAX_SAFE_INTEGER);
    // Landfill numbers fit one place, the milli-unit remainder fits Uint16.
    expect(BALANCE.sanitation.landfill.capacityPerTile).toBeLessThan(MAX_STORED_MASS);
    expect(BALANCE.waste.fixedPoint - 1).toBeLessThan(0xffff);
  });

  it('addMass refuses to leave the range instead of losing mass', () => {
    expect(addMass(2, 3)).toBe(5);
    expect(addMass(MAX_STORED_MASS - 1, 1)).toBe(MAX_STORED_MASS);
    expect(() => addMass(MAX_STORED_MASS, 1)).toThrow(RangeError);
    expect(() => addMass(1, -2)).toThrow(RangeError);
    expect(() => addMass(0.5, 1)).toThrow(RangeError);
  });

  it('stored mass is backlogs plus street piles plus landfill contents', () => {
    const store: WasteStore = { street: [{ tile: 1, amount: 4 }], landfill: [{ tile: 2, stored: 10, remainder: 500 }] };
    expect(totalStoredMass([{ waste: 3 }, { waste: 0 }], store)).toBe(17);
    expect(totalStoredMass([], emptyWasteStore())).toBe(0);
  });

  it('validates order, tiles, bounds and landfill tiles', () => {
    const world = createWorld(4, 4);
    world.zone[5] = ZoneType.Landfill;
    world.zone[6] = ZoneType.Landfill;
    const ok: WasteStore = {
      street: [{ tile: 0, amount: 1 }, { tile: 9, amount: 7 }],
      landfill: [{ tile: 5, stored: 0, remainder: 1 }, { tile: 6, stored: 2500, remainder: 0 }],
    };
    expect(wasteStoreIssue(ok, world)).toBeNull();
    expect(wasteStoreIssue(emptyWasteStore(), world)).toBeNull();
    const bad: [WasteStore, RegExp][] = [
      [{ street: [{ tile: 9, amount: 1 }, { tile: 0, amount: 1 }], landfill: [] }, /ascend/],
      [{ street: [{ tile: 3, amount: 1 }, { tile: 3, amount: 1 }], landfill: [] }, /ascend/],
      [{ street: [{ tile: 16, amount: 1 }], landfill: [] }, /not a tile/],
      [{ street: [{ tile: 1, amount: 0 }], landfill: [] }, /amount/],
      [{ street: [{ tile: 1, amount: 1.5 }], landfill: [] }, /amount/],
      [{ street: [{ tile: 1, amount: MAX_STORED_MASS + 1 }], landfill: [] }, /amount/],
      [{ street: [], landfill: [{ tile: 4, stored: 1, remainder: 0 }] }, /not a landfill tile/],
      [{ street: [], landfill: [{ tile: 5, stored: -1, remainder: 0 }] }, /stored/],
      [{ street: [], landfill: [{ tile: 5, stored: 1, remainder: 1000 }] }, /remainder/],
      [{ street: [], landfill: [{ tile: 5, stored: 0, remainder: 0 }] }, /empty tile/],
      [{ street: [], landfill: [{ tile: 5, stored: Number.NaN, remainder: 0 }] }, /stored/],
    ];
    for (const [store, message] of bad) expect(wasteStoreIssue(store, world), JSON.stringify(store)).toMatch(message);
  });
});
