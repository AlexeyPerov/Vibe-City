import { describe, expect, it } from 'vitest';
import type { SimEvent, WorldChange } from '../core/events.ts';
import { hashState } from '../core/hash.ts';
import { createNewGame } from '../core/state.ts';
import { idx } from '../core/world/world.ts';
import { GameSession } from './session.ts';

function session(speed: 0 | 1 | 2 | 3 = 1): GameSession {
  return new GameSession(createNewGame({ seed: 11 }), { speed });
}

describe('GameSession', () => {
  it('queues commands while running and applies them at the start of the next tick', () => {
    const s = session(1);
    const result = s.dispatch({ type: 'setTaxRate', zone: 'R', rate: 9 });
    expect(result.ok).toBe(true);
    expect(s.state.economy.taxRates.R).toBe(7);
    expect(s.pendingCommands).toHaveLength(1);

    s.step(1);
    expect(s.state.economy.taxRates.R).toBe(9);
    expect(s.pendingCommands).toHaveLength(0);
    expect(s.commandLog).toEqual([{ tick: 0, cmd: { type: 'setTaxRate', zone: 'R', rate: 9 } }]);
  });

  it('applies commands immediately while paused', () => {
    const s = session(0);
    s.step(5);
    expect(s.dispatch({ type: 'setTaxRate', zone: 'I', rate: 3 }).ok).toBe(true);
    expect(s.state.economy.taxRates.I).toBe(3);
    expect(s.pendingCommands).toHaveLength(0);
    expect(s.commandLog).toEqual([{ tick: 5, cmd: { type: 'setTaxRate', zone: 'I', rate: 3 } }]);
  });

  it('does not queue or log invalid commands', () => {
    const s = session(1);
    expect(s.dispatch({ type: 'setCityName', name: '' }).ok).toBe(false);
    expect(s.pendingCommands).toHaveLength(0);
    s.step(1);
    expect(s.commandLog).toHaveLength(0);
  });

  it('preview validates without applying or queueing', () => {
    const s = session(0);
    expect(s.preview({ type: 'setTaxRate', zone: 'C', rate: 15 }).ok).toBe(true);
    expect(s.state.economy.taxRates.C).toBe(7);
    expect(s.pendingCommands).toHaveLength(0);
  });

  it('step runs ticks synchronously at any speed, including pause', () => {
    const s = session(0);
    s.step(30);
    expect(s.state.tick).toBe(30);
    expect(() => s.step(-1)).toThrow(RangeError);
  });

  it('advance converts real time into ticks at the current speed', () => {
    const s = session(2);
    let ticks = 0;
    for (let frame = 0; frame < 60; frame++) ticks += s.advance(1000 / 60);
    expect(ticks).toBe(10);
    expect(s.state.tick).toBe(10);
    s.setSpeed(0);
    expect(s.advance(1000)).toBe(0);
  });

  it('notifies event listeners once per batch and stops after unsubscribe', () => {
    const s = session(0);
    const batches: SimEvent[][] = [];
    const off = s.onEvents((events) => batches.push(events));
    s.step(60);
    expect(batches).toHaveLength(1);
    // Monthly systems add their own events (the budget, notifications) to the same batch.
    expect(batches[0]?.filter((e) => e.kind === 'monthStarted')).toEqual([
      { kind: 'monthStarted', tick: 30 },
      { kind: 'monthStarted', tick: 60 },
    ]);
    off();
    s.step(30);
    expect(batches).toHaveLength(1);
  });

  it('replaceState swaps the state, clears queue and log, and signals a full rebuild', () => {
    const s = session(1);
    s.dispatch({ type: 'setTaxRate', zone: 'R', rate: 1 });
    s.step(1);
    s.dispatch({ type: 'setTaxRate', zone: 'R', rate: 2 });
    const changes: WorldChange[] = [];
    s.onChange((change) => changes.push(change));

    const next = createNewGame({ seed: 99, size: 32 });
    s.replaceState(next);
    expect(s.state).toBe(next);
    expect(s.pendingCommands).toHaveLength(0);
    expect(s.commandLog).toHaveLength(0);
    expect(changes).toHaveLength(1);
    expect(changes[0]?.full).toBe(true);
  });

  it('keeps the inspected tile in the session, not in the game state', () => {
    const s = session(1);
    expect(s.selectedTile).toBeNull();
    s.selectTile({ x: 3, y: 4 });
    expect(s.selectedTile).toEqual({ x: 3, y: 4 });
    s.selectTile({ x: 999, y: 0 });
    expect(s.selectedTile).toBeNull();
    s.selectTile({ x: 1, y: 1 });
    s.replaceState(createNewGame({ seed: 5, size: 32 }));
    expect(s.selectedTile).toBeNull();
  });

  it('runs without any DOM globals', () => {
    expect(typeof (globalThis as { window?: unknown }).window).toBe('undefined');
    const s = session(3);
    s.advance(1000);
    expect(s.state.tick).toBeGreaterThan(0);
  });

  it('accepts the debug spawn command only with dev commands; it runs deterministically (T12)', () => {
    const cmd = { type: 'debugSpawnBuilding', kind: 'I', x: 20, y: 20, level: 2 } as const;
    const plain = new GameSession(createNewGame({ seed: 5, size: 32 }), { speed: 0 });
    expect(plain.dispatch(cmd)).toMatchObject({ ok: false, issues: [{ code: 'dev_only' }] });
    expect(plain.preview(cmd).issues[0]?.code).toBe('dev_only');

    const hashes: string[] = [];
    for (let k = 0; k < 2; k++) {
      const dev = new GameSession(createNewGame({ seed: 5, size: 32 }), { speed: 0, devCommands: true });
      expect(dev.state.world.road[idx(dev.state.world, 20, 20)]).toBe(0);
      expect(dev.dispatch(cmd).ok).toBe(true);
      expect(dev.commandLog.map((e) => e.cmd.type)).toEqual(['debugSpawnBuilding']);
      dev.step(40);
      hashes.push(hashState(dev.state));
    }
    expect(hashes[0]).toBe(hashes[1]);
  });
});
