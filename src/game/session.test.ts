import { describe, expect, it } from 'vitest';
import { placeableSpec } from '../core/config/civic.ts';
import type { SimEvent, WorldChange } from '../core/events.ts';
import { hashState } from '../core/hash.ts';
import type { Command } from '../core/rules/commands.ts';
import { blankGame, HIGHWAY_ROW, stampBuilding } from '../core/rules/test-helpers.ts';
import { stepTick } from '../core/sim/tick.ts';
import { createNewGame } from '../core/state.ts';
import { RoadType } from '../core/types.ts';
import { idx } from '../core/world/world.ts';
import { GameSession, UNDO_DEPTH } from './session.ts';

function session(speed: 0 | 1 | 2 | 3 = 1): GameSession {
  return new GameSession(createNewGame({ seed: 11 }), { speed });
}

describe('GameSession', () => {
  it('queues commands while running and applies them at the start of the next tick', () => {
    const s = session(1);
    const result = s.dispatch({ type: 'setTaxRate', zone: 'R', rate: 9 });
    expect(result.ok).toBe(true);
    expect(s.state.economy.taxRates.R1).toBe(90);
    expect(s.pendingCommands).toHaveLength(1);

    s.step(1);
    expect(s.state.economy.taxRates.R1).toBe(90);
    expect(s.pendingCommands).toHaveLength(0);
    expect(s.commandLog).toEqual([{ tick: 0, cmd: { type: 'setTaxRate', zone: 'R', rate: 9 } }]);
  });

  it('applies commands immediately while paused', () => {
    const s = session(0);
    s.step(5);
    expect(s.dispatch({ type: 'setTaxRate', zone: 'I', rate: 3 }).ok).toBe(true);
    expect(s.state.economy.taxRates.IM).toBe(30);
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
    expect(s.state.economy.taxRates.Cs1).toBe(90);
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

describe('GameSession undo (P2-D52)', () => {
  const ROW = HIGHWAY_ROW + 1;
  const road = (x: number, length = 3): Command => ({
    type: 'buildRoad',
    path: Array.from({ length }, (_, k) => ({ x, y: ROW + k })),
  });
  const pump: Command = { type: 'placeBuilding', kind: 'water_pump', x: 20, y: ROW };
  const blank = (speed: 0 | 1 = 0) => new GameSession(blankGame({ funds: 50_000 }), { speed });

  it('paused: last in, first out; each undo applies at once and gives the money back', () => {
    const s = blank(0);
    const funds = s.state.economy.funds;
    expect(s.dispatch(pump).ok).toBe(true);
    expect(s.dispatch(road(10)).ok).toBe(true);
    expect(s.undoStack.map((r) => r.cmd.type)).toEqual(['placeBuilding', 'buildRoad']);
    expect(s.undoTarget()).toMatchObject({ kind: 'applied', record: { cmd: { type: 'buildRoad' } } });

    const first = s.undo();
    expect(first.result).toMatchObject({ ok: true, refund: 30 });
    expect(s.state.world.road[idx(s.state.world, 10, ROW)]).toBe(RoadType.None);
    expect(s.undoStack.map((r) => r.cmd.type)).toEqual(['placeBuilding']);
    expect(s.undo().result).toMatchObject({ ok: true, refund: placeableSpec('water_pump').cost });
    expect(s.state.economy.funds).toBe(funds);
    expect(s.state.buildings).toHaveLength(0);
    expect(s.undo()).toEqual({ target: null, result: expect.objectContaining({ ok: false, issues: [expect.objectContaining({ code: 'nothing_to_do' })] }) });
    expect(s.commandLog.map((e) => e.cmd.type)).toEqual(['placeBuilding', 'buildRoad', 'undo', 'undo']);
  });

  it('running: a build command still in the queue is withdrawn, nothing charged or logged', () => {
    const s = blank(1);
    const funds = s.state.economy.funds;
    expect(s.dispatch(road(10)).ok).toBe(true);
    expect(s.undoTarget()).toMatchObject({ kind: 'queued', cmd: road(10), tiles: { length: 3 } });
    const outcome = s.undo();
    expect(outcome).toMatchObject({ target: { kind: 'queued' }, result: { ok: true, refund: 0 } });
    expect(s.pendingCommands).toHaveLength(0);
    s.step(1);
    expect(s.state.economy.funds).toBe(funds);
    expect(s.commandLog).toHaveLength(0);
    expect(s.undoStack).toHaveLength(0);
  });

  it('running: the undo waits in the queue (pending), applies at the next tick and leaves the stack', () => {
    const s = blank(1);
    s.dispatch(pump);
    s.dispatch(road(10));
    s.step(1);
    const funds = s.state.economy.funds;
    expect(s.undo().result).toMatchObject({ ok: true, refund: 30 });
    expect(s.pendingCommands.map((c) => c.type)).toEqual(['undo']);
    // The road's undo is on its way: the next press goes for the pump.
    expect(s.undoTarget()).toMatchObject({ kind: 'applied', record: { cmd: { type: 'placeBuilding' } } });
    expect(s.undo().result.ok).toBe(true);
    expect(s.undoTarget()).toBeNull();
    s.step(1);
    expect(s.state.economy.funds).toBe(funds + 30 + placeableSpec('water_pump').cost);
    expect(s.undoStack).toHaveLength(0);
    expect(s.commandLog.map((e) => [e.tick, e.cmd.type])).toEqual([
      [0, 'placeBuilding'],
      [0, 'buildRoad'],
      [1, 'undo'],
      [1, 'undo'],
    ]);
  });

  it('an undo that fails at its tick frees the entry again (the world changed under it)', () => {
    const s = blank(1);
    s.dispatch(pump);
    s.step(1);
    s.dispatch({ type: 'bulldoze', rect: { x: 20, y: ROW, w: 1, h: 1 } });
    expect(s.undo().result.ok).toBe(true); // the pump still stands now
    s.step(1);
    expect(s.undoStack).toHaveLength(1);
    expect(s.undoTarget()).toMatchObject({ kind: 'applied' });
    expect(s.undo().result).toMatchObject({ ok: false, issues: [{ code: 'undo_changed' }] });
  });

  it('a top the world no longer matches stops the chain with its reason; the ones below wait', () => {
    const s = blank(0);
    s.dispatch(road(10));
    s.dispatch({ type: 'zone', rect: { x: 11, y: ROW, w: 2, h: 2 }, zone: 'R' });
    stampBuilding(s.state, { x: 11, y: ROW });
    expect(s.undo().result).toMatchObject({ ok: false, issues: [{ code: 'undo_built' }] });
    expect(s.undoStack).toHaveLength(2);
    expect(s.state.world.road[idx(s.state.world, 10, ROW)]).toBe(RoadType.Road);
  });

  it('a month close ends the undo of everything before it; a new city or a load clears it', () => {
    const s = blank(0);
    s.step(29);
    s.dispatch(road(10));
    expect(s.undoStack).toHaveLength(1);
    s.step(1);
    expect(s.state.tick).toBe(30);
    expect(s.undoStack).toHaveLength(0);
    s.dispatch(road(12));
    expect(s.undoStack).toHaveLength(1);
    s.replaceState(blankGame());
    expect(s.undoStack).toHaveLength(0);
  });

  it(`keeps at most ${UNDO_DEPTH} actions`, () => {
    const s = blank(0);
    for (let x = 6; x < 6 + UNDO_DEPTH + 3; x++) expect(s.dispatch(road(x, 1)).ok).toBe(true);
    expect(s.undoStack).toHaveLength(UNDO_DEPTH);
    expect(s.undoStack[0]?.cmd).toEqual(road(9, 1));
  });

  it('a log with undos (paused and running) replays to the same hash', () => {
    const s = new GameSession(createNewGame({ seed: 7, size: 64 }), { speed: 1 });
    s.step(5);
    s.dispatch({ type: 'buildRoad', path: Array.from({ length: 20 }, (_, k) => ({ x: 30, y: 2 + k })) });
    s.step(1);
    s.dispatch({ type: 'zone', rect: { x: 31, y: 4, w: 2, h: 8 }, zone: 'R' });
    s.step(1);
    s.undo(); // the zoning, at the next tick
    s.step(3);
    s.setSpeed(0);
    s.dispatch({ type: 'placeBuilding', kind: 'coal_plant', x: 25, y: 6 }); // 4×4 west of the highway on x = 29
    s.undo(); // at once
    s.setSpeed(1);
    s.step(40);
    expect(s.commandLog.map((e) => e.cmd.type)).toEqual(['buildRoad', 'zone', 'undo', 'placeBuilding', 'undo']);

    // Replayed as the log says: each command at the start of its tick (a JSON copy, as the debug console would).
    const replay = createNewGame({ seed: 7, size: 64 });
    const log = JSON.parse(JSON.stringify(s.commandLog)) as { tick: number; cmd: Command }[];
    while (replay.tick < s.state.tick) {
      const { commands } = stepTick(replay, log.filter((e) => e.tick === replay.tick).map((e) => e.cmd));
      for (const { cmd, result } of commands) expect(result.ok, cmd.type).toBe(true);
    }
    expect(hashState(replay)).toBe(hashState(s.state));
  });
});
