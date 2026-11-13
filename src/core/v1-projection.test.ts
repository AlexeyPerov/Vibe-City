import { describe, expect, it } from 'vitest';
import { hashState } from './hash.ts';
import { stepTick } from './sim/tick.ts';
import { createNewGame } from './state.ts';
import { v1Projection, V1_HISTORY_MONTHS } from './v1-projection.ts';
import { addBuilding } from './world/buildings.ts';

describe('v1Projection (P2-00)', () => {
  it('drops exactly the proto-2 parts and leaves the state untouched', () => {
    const state = createNewGame({ seed: 9, size: 32 });
    addBuilding(state, { kind: 'R', x: 3, y: 3, w: 1, h: 1, level: 1, variant: 0, state: 'active', readyAt: 0, bornAt: 0, troubleMonths: 0 });
    const before = hashState(state);
    const view = v1Projection(state) as unknown as Record<string, Record<string, unknown>>;
    expect(Object.keys(view).sort()).toEqual(
      ['version', 'meta', 'tick', 'rng', 'world', 'buildings', 'buildingIndex', 'nextBuildingId', 'economy', 'growth', 'stats', 'flags', 'cooldowns'].sort(),
    );
    expect(state.version).toBe(2);
    expect(view.version).toBe(1); // the first prototype's state version (v2 since P2-07)
    expect(Object.keys(view.economy!)).not.toContain('funding');
    expect(Object.keys(view.economy!)).not.toContain('loan');
    expect(Object.keys(view.economy!)).not.toContain('ledger');
    expect(Object.keys(view.world!)).not.toContain('density');
    expect(Object.keys((view.buildings as unknown as object[])[0]!).sort()).toEqual(
      ['id', 'kind', 'x', 'y', 'w', 'h', 'level', 'variant', 'state', 'readyAt', 'bornAt', 'troubleMonths'].sort(),
    );
    expect(hashState(state)).toBe(before);
    expect(state.economy.funding.police).toBe(100);
    expect(state.buildings[0]!.health).toBe(50);
  });

  it('cuts the budget history back to the first-prototype report: six fields, three lines, 24 months (P2-03)', () => {
    const state = createNewGame({ seed: 9, size: 32 });
    for (let t = 0; t < 30 * (V1_HISTORY_MONTHS + 2); t++) stepTick(state);
    expect(state.economy.history).toHaveLength(V1_HISTORY_MONTHS + 2);
    const before = hashState(state);
    const economy = (v1Projection(state) as unknown as { economy: { history: Record<string, unknown>[]; lastMonth: Record<string, unknown> } }).economy;
    expect(economy.history).toHaveLength(V1_HISTORY_MONTHS);
    expect(economy.history[0]!.monthStartTick).toBe(state.economy.history[2]!.monthStartTick);
    for (const row of [...economy.history, economy.lastMonth]) {
      expect(Object.keys(row).sort()).toEqual(['demand', 'expenses', 'funds', 'income', 'monthStartTick', 'population']);
      expect(Object.keys(row.expenses as object).sort()).toEqual(['power', 'roads', 'water']);
    }
    expect(economy.lastMonth).toEqual(economy.history.at(-1));
    expect(hashState(state)).toBe(before);
    expect(state.economy.history[0]!.cashflow).not.toBeNull();
  });
});
