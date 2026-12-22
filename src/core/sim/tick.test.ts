import { describe, expect, it } from 'vitest';
import { createNewGame } from '../state.ts';
import { stepTick, type SimSystem } from './tick.ts';

describe('stepTick', () => {
  it('advances the tick by one and applies commands first', () => {
    const state = createNewGame({ seed: 1 });
    const result = stepTick(state, [{ type: 'setTaxRate', zone: 'C', rate: 11 }]);
    expect(state.tick).toBe(1);
    expect(state.economy.taxRates.Cs1).toBe(110);
    expect(result.commands).toHaveLength(1);
    expect(result.commands[0]?.result.ok).toBe(true);
  });

  it('reports commands that became invalid as commandRejected events', () => {
    const state = createNewGame({ seed: 1 });
    const result = stepTick(state, [{ type: 'buildRoad', path: [{ x: -5, y: -5 }] }]);
    expect(result.commands[0]?.result.ok).toBe(false);
    expect(result.events).toEqual([
      { kind: 'commandRejected', cmd: { type: 'buildRoad', path: [{ x: -5, y: -5 }] }, issues: expect.any(Array) },
    ]);
  });

  it('runs daily systems every tick and monthly systems on the last day of each month, in order', () => {
    const state = createNewGame({ seed: 1 });
    const calls: string[] = [];
    const systems: SimSystem[] = [
      { name: 'a', daily: (s) => calls.push(`a.daily@${s.tick}`), monthly: (s) => calls.push(`a.monthly@${s.tick}`) },
      { name: 'b', monthly: (s) => calls.push(`b.monthly@${s.tick}`) },
    ];
    const events = [];
    for (let i = 0; i < 60; i++) events.push(...stepTick(state, [], systems).events);

    expect(calls.filter((c) => c.includes('daily'))).toHaveLength(60);
    expect(calls.filter((c) => c.includes('monthly'))).toEqual([
      'a.monthly@29',
      'b.monthly@29',
      'a.monthly@59',
      'b.monthly@59',
    ]);
    expect(events).toEqual([
      { kind: 'monthStarted', tick: 30 },
      { kind: 'monthStarted', tick: 60 },
    ]);
  });
});
