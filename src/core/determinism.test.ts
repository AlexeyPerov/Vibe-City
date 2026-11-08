// Determinism (D-15): equal seed + equal command log ⇒ equal state hash.
// Grows with every simulation task: add their commands to SCRIPT and keep the run long.

import { describe, expect, it } from 'vitest';
import { GameSession } from '../game/session.ts';
import { hashState } from './hash.ts';
import type { Command } from './rules/commands.ts';
import { stepTick } from './sim/tick.ts';
import { createNewGame } from './state.ts';

const YEAR = 360;

/** Commands by tick, applied at the start of that tick. */
const SCRIPT: [tick: number, cmd: Command][] = [
  [0, { type: 'setCityName', name: 'Determinism Falls' }],
  [15, { type: 'setTaxRate', zone: 'R', rate: 9 }],
  [15, { type: 'setTaxRate', zone: 'C', rate: 5 }],
  [200, { type: 'setTaxRate', zone: 'I', rate: 14 }],
  [700, { type: 'setTaxRate', zone: 'R', rate: 6 }],
];

function run(seed: number, ticks: number, script = SCRIPT): string {
  const state = createNewGame({ seed, size: 64 });
  for (let tick = 0; tick < ticks; tick++) {
    const commands = script.filter(([t]) => t === tick).map(([, cmd]) => cmd);
    stepTick(state, commands);
  }
  return hashState(state);
}

describe('determinism', () => {
  it('two runs with the same seed and commands end with the same hash', () => {
    expect(run(42, 3 * YEAR)).toBe(run(42, 3 * YEAR));
  });

  it('a different seed or command log gives a different hash', () => {
    const base = run(42, YEAR);
    expect(run(43, YEAR)).not.toBe(base);
    expect(run(42, YEAR, SCRIPT.slice(1))).not.toBe(base);
  });

  it('replaying a session command log reproduces the session state', () => {
    const session = new GameSession(createNewGame({ seed: 7, size: 64 }), { speed: 1 });
    session.step(10);
    session.dispatch({ type: 'setTaxRate', zone: 'R', rate: 12 });
    session.step(50);
    session.setSpeed(0);
    session.dispatch({ type: 'setTaxRate', zone: 'C', rate: 2 }); // applied immediately while paused
    session.setSpeed(2);
    session.step(100);

    const script = session.commandLog.map(({ tick, cmd }) => [tick, cmd] as [number, Command]);
    expect(run(7, session.state.tick, script)).toBe(hashState(session.state));
  });
});
