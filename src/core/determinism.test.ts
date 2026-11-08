// Determinism (D-15): equal seed + equal command log ⇒ equal state hash.
// Grows with every simulation task: add their commands to SCRIPT and keep the run long.

import { describe, expect, it } from 'vitest';
import { GameSession } from '../game/session.ts';
import { hashState } from './hash.ts';
import type { Command } from './rules/commands.ts';
import { stepTick } from './sim/tick.ts';
import { createNewGame } from './state.ts';

const YEAR = 360;

/** A straight road from (x0, y0) to (x1, y1) along one axis. */
function road(x0: number, y0: number, x1: number, y1: number): Command {
  const path = [];
  const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
  for (let k = 0; k <= n; k++) path.push({ x: x0 + Math.sign(x1 - x0) * k, y: y0 + Math.sign(y1 - y0) * k });
  return { type: 'buildRoad', path };
}

/** Commands by tick, applied at the start of that tick. Valid on any 64×64 map (no buildings yet). */
const SCRIPT: [tick: number, cmd: Command][] = [
  [0, { type: 'setCityName', name: 'Determinism Falls' }],
  [0, road(10, 2, 10, 60)], // crosses a horizontal highway
  [0, road(10, 20, 50, 20)], // crosses a vertical highway
  [1, { type: 'zone', rect: { x: 11, y: 10, w: 4, h: 9 }, zone: 'R' }],
  [1, { type: 'zone', rect: { x: 11, y: 21, w: 12, h: 2 }, zone: 'C' }],
  [1, { type: 'placeBuilding', kind: 'power_plant', x: 6, y: 12 }], // reaches road x = 10
  [1, { type: 'placeBuilding', kind: 'water_pump', x: 8, y: 15 }],
  [15, { type: 'setTaxRate', zone: 'R', rate: 9 }],
  [15, { type: 'setTaxRate', zone: 'C', rate: 5 }],
  [40, { type: 'zone', rect: { x: 6, y: 30, w: 4, h: 6 }, zone: 'I' }],
  [100, { type: 'dezone', rect: { x: 11, y: 10, w: 2, h: 2 } }],
  [200, { type: 'setTaxRate', zone: 'I', rate: 14 }],
  [200, { type: 'bulldoze', rect: { x: 9, y: 40, w: 3, h: 3 } }],
  [400, { type: 'bulldoze', rect: { x: 8, y: 15, w: 1, h: 1 } }], // the pump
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

  it('every scripted command applies (the script exercises the map commands for real)', () => {
    for (const seed of [42, 43]) {
      const state = createNewGame({ seed, size: 64 });
      for (let tick = 0; tick <= 700; tick++) {
        const commands = SCRIPT.filter(([t]) => t === tick).map(([, cmd]) => cmd);
        for (const { cmd, result } of stepTick(state, commands).commands) {
          expect(result.ok, `${cmd.type} at tick ${tick}, seed ${seed}`).toBe(true);
        }
      }
    }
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
    session.dispatch(road(30, 1, 30, 62));
    session.step(50);
    session.setSpeed(0);
    session.dispatch({ type: 'setTaxRate', zone: 'C', rate: 2 }); // applied immediately while paused
    session.dispatch({ type: 'zone', rect: { x: 31, y: 5, w: 3, h: 20 }, zone: 'R' });
    session.setSpeed(2);
    session.dispatch({ type: 'bulldoze', rect: { x: 29, y: 10, w: 3, h: 2 } });
    session.step(100);
    expect(session.commandLog).toHaveLength(5);

    const script = session.commandLog.map(({ tick, cmd }) => [tick, cmd] as [number, Command]);
    expect(run(7, session.state.tick, script)).toBe(hashState(session.state));
  });
});
