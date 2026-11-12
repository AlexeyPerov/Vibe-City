import { describe, expect, it } from 'vitest';
import { createWorldChange } from '../events.ts';
import { createNewGame } from '../state.ts';
import { applyCommand } from './apply.ts';
import { isCommandType, PLANNED_COMMANDS, type Command, type CommandType } from './commands.ts';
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

  it('every command type has a handler, except the planned proto-2 ones (P2-00)', () => {
    const state = createNewGame({ seed: 1 });
    const commands: Command[] = [
      { type: 'buildRoad', path: [{ x: 0, y: 0 }] },
      { type: 'zone', rect: { x: 0, y: 0, w: 1, h: 1 }, zone: 'R' },
      { type: 'dezone', rect: { x: 0, y: 0, w: 1, h: 1 } },
      { type: 'bulldoze', rect: { x: 0, y: 0, w: 1, h: 1 } },
      { type: 'placeBuilding', kind: 'water_pump', x: 0, y: 0 },
      { type: 'setTaxRate', zone: 'R', rate: 7 },
      { type: 'setCityName', name: 'X' },
    ];
    for (const cmd of commands) {
      expect(validateCommand(state, cmd).issues.map((i) => i.code), cmd.type).not.toContain('not_implemented');
    }
  });

  it('planned commands have a fixed contract and answer not_implemented with their owner task (P2-00)', () => {
    const state = createNewGame({ seed: 1 });
    const planned: Command[] = [
      { type: 'zoneLandfill', rect: { x: 0, y: 0, w: 1, h: 1 } },
      { type: 'setFunding', department: 'police', level: 50 },
      { type: 'takeLoan' },
    ];
    expect(planned.map((c) => c.type).sort()).toEqual(Object.keys(PLANNED_COMMANDS).sort());
    const funds = state.economy.funds;
    for (const cmd of planned) {
      expect(isCommandType(cmd.type)).toBe(true);
      const result = applyCommand(state, cmd, ctx());
      expect(result, cmd.type).toMatchObject({ ok: false, cost: 0, issues: [{ code: 'not_implemented' }] });
      expect(PLANNED_COMMANDS[cmd.type as CommandType]).toMatch(/^P2-\d\d$/);
    }
    expect(state.economy.funds).toBe(funds);
    // P2-01 registered its handlers: zoning with a density and setZoneDensity are real commands.
    const dense: Command[] = [
      { type: 'zone', rect: { x: 0, y: 0, w: 1, h: 1 }, zone: 'R', density: 'high' },
      { type: 'setZoneDensity', rect: { x: 0, y: 0, w: 1, h: 1 }, density: 'high' },
    ];
    for (const cmd of dense) expect(validateCommand(state, cmd).issues.map((i) => i.code), cmd.type).not.toContain('not_implemented');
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
