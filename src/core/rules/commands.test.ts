import { describe, expect, it } from 'vitest';
import { createWorldChange } from '../events.ts';
import { createNewGame } from '../state.ts';
import { applyCommand } from './apply.ts';
import type { Command } from './commands.ts';
import type { ApplyContext } from './registry.ts';
import { validateCommand } from './validate.ts';

function ctx(): ApplyContext {
  return { changes: createWorldChange(), events: [] };
}

describe('command validation and application', () => {
  it('setTaxRate clamps to 0..20 and rounds to an integer', () => {
    const state = createNewGame({ seed: 1 });
    expect(applyCommand(state, { type: 'setTaxRate', zone: 'R', rate: 9 }, ctx()).ok).toBe(true);
    expect(state.economy.taxRates.R).toBe(9);
    applyCommand(state, { type: 'setTaxRate', zone: 'C', rate: 35 }, ctx());
    applyCommand(state, { type: 'setTaxRate', zone: 'I', rate: -4 }, ctx());
    expect(state.economy.taxRates).toEqual({ R: 9, C: 20, I: 0 });
    applyCommand(state, { type: 'setTaxRate', zone: 'R', rate: 12.6 }, ctx());
    expect(state.economy.taxRates.R).toBe(13);
  });

  it('setTaxRate rejects a bad zone or a non-finite rate without changing state', () => {
    const state = createNewGame({ seed: 1 });
    const badZone = { type: 'setTaxRate', zone: 'X', rate: 5 } as unknown as Command;
    const badRate: Command = { type: 'setTaxRate', zone: 'R', rate: Number.NaN };
    for (const cmd of [badZone, badRate]) {
      const result = applyCommand(state, cmd, ctx());
      expect(result.ok).toBe(false);
      expect(result.issues[0]?.code).toBe('invalid_value');
    }
    expect(state.economy.taxRates).toEqual({ R: 7, C: 7, I: 7 });
  });

  it('setCityName trims and limits the name', () => {
    const state = createNewGame({ seed: 1 });
    expect(applyCommand(state, { type: 'setCityName', name: '  Springfield ' }, ctx()).ok).toBe(true);
    expect(state.meta.name).toBe('Springfield');
    expect(validateCommand(state, { type: 'setCityName', name: '   ' }).ok).toBe(false);
    expect(validateCommand(state, { type: 'setCityName', name: 'x'.repeat(41) }).ok).toBe(false);
  });

  it('known commands without a handler are honestly not implemented', () => {
    const state = createNewGame({ seed: 1 });
    // placeBuilding arrives with T06; the build tools (T04) rely on this answer until then.
    const result = validateCommand(state, { type: 'placeBuilding', kind: 'power_plant', x: 2, y: 2 });
    expect(result).toMatchObject({ ok: false, issues: [{ code: 'not_implemented' }] });
  });

  it('unknown or malformed commands are rejected', () => {
    const state = createNewGame({ seed: 1 });
    for (const cmd of [{ type: 'teleport' }, null, {}, 'setTaxRate'] as unknown as Command[]) {
      expect(validateCommand(state, cmd)).toMatchObject({ ok: false, issues: [{ code: 'unknown_command' }] });
    }
  });

  it('validation never mutates the state', () => {
    const state = createNewGame({ seed: 1 });
    validateCommand(state, { type: 'setTaxRate', zone: 'R', rate: 15 });
    expect(state.economy.taxRates.R).toBe(7);
  });
});
