import { describe, expect, it } from 'vitest';
import { createWorldChange } from '../events.ts';
import { createNewGame, defaultTaxRates } from '../state.ts';
import { applyCommand } from './apply.ts';
import { isCommandType, PLANNED_COMMANDS, type Command } from './commands.ts';
import type { ApplyContext } from './registry.ts';
import { validateCommand } from './validate.ts';

function ctx(): ApplyContext {
  return { changes: createWorldChange(), events: [] };
}

describe('command validation and application', () => {
  it('setTaxRate takes a whole percent 0..20; out of range or a fraction is refused (P3-03)', () => {
    const state = createNewGame({ seed: 1 });
    expect(applyCommand(state, { type: 'setTaxRate', zone: 'R', rate: 12 }, ctx()).ok).toBe(true);
    expect(state.economy.taxRates.R1).toBe(120);
    for (const rate of [35, -4, 12.6]) expect(applyCommand(state, { type: 'setTaxRate', zone: 'C', rate }, ctx()).ok, String(rate)).toBe(false);
    applyCommand(state, { type: 'setTaxRate', zone: 'C', rate: 20 }, ctx());
    applyCommand(state, { type: 'setTaxRate', zone: 'I', rate: 0 }, ctx());
    expect([state.economy.taxRates.R2, state.economy.taxRates.Co3, state.economy.taxRates.IHT]).toEqual([120, 200, 0]);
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
    expect(state.economy.taxRates).toEqual(defaultTaxRates());
  });

  it('setCityName trims and limits the name', () => {
    const state = createNewGame({ seed: 1 });
    expect(applyCommand(state, { type: 'setCityName', name: '  Springfield ' }, ctx()).ok).toBe(true);
    expect(state.meta.name).toBe('Springfield');
    expect(validateCommand(state, { type: 'setCityName', name: '   ' }).ok).toBe(false);
    expect(validateCommand(state, { type: 'setCityName', name: 'x'.repeat(41) }).ok).toBe(false);
  });

  it('every command type has a handler (P2-05 registered the last planned one)', () => {
    const state = createNewGame({ seed: 1 });
    const commands: Command[] = [
      { type: 'buildRoad', path: [{ x: 0, y: 0 }] },
      { type: 'zone', rect: { x: 0, y: 0, w: 1, h: 1 }, zone: 'R' },
      { type: 'dezone', rect: { x: 0, y: 0, w: 1, h: 1 } },
      { type: 'bulldoze', rect: { x: 0, y: 0, w: 1, h: 1 } },
      { type: 'placeBuilding', kind: 'water_pump', x: 0, y: 0 },
      { type: 'setTaxRate', zone: 'R', rate: 7 },
      { type: 'setCityName', name: 'X' },
      { type: 'zoneLandfill', rect: { x: 0, y: 0, w: 1, h: 1 } },
    ];
    for (const cmd of commands) {
      expect(validateCommand(state, cmd).issues.map((i) => i.code), cmd.type).not.toContain('not_implemented');
    }
  });

  it('no planned command is left: every proto-2 contract has its handler (P2-00 → P2-05)', () => {
    const state = createNewGame({ seed: 1 });
    expect(Object.keys(PLANNED_COMMANDS)).toEqual([]);
    expect(isCommandType('zoneLandfill')).toBe(true);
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
    expect(state.economy.taxRates.R1).toBe(90);
  });
});
