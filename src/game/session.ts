// GameSession owns the GameState and connects simulation, timing and listeners (ARCHITECTURE §6).
// DOM-free: the autoplayer, benchmarks and Node tests run it as is.

import {
  createWorldChange,
  fullWorldChange,
  isEmptyChange,
  mergeChanges,
  type SimEvent,
  type WorldChange,
} from '../core/events.ts';
import { applyCommandRecorded } from '../core/rules/apply.ts';
import { isUndoableCommand } from '../core/rules/cmd-undo.ts';
import { rejected, type Command, type UndoableCommand, type UndoRecord, type ValidationResult } from '../core/rules/commands.ts';
import { getCommandHandler, type ApplyContext } from '../core/rules/registry.ts';
import { validateCommand } from '../core/rules/validate.ts';
import { monthIndexOf } from '../core/sim/clock.ts';
import { diagnosticsContext, type DiagnosticsContext } from '../core/sim/diagnostics.ts';
import { stepTick } from '../core/sim/tick.ts';
import type { GameState } from '../core/state.ts';
import type { TileCoord, TileIndex } from '../core/types.ts';
import { inBounds } from '../core/world/world.ts';
import { FixedStepLoop, type Speed } from './loop.ts';

export interface SessionOptions {
  /** Accept debug-only commands (dev builds and `?debug=1`). */
  devCommands?: boolean;
  /** Initial speed; 0 is paused. */
  speed?: Speed;
}

export interface CommandLogEntry {
  /** Tick at whose start the command was applied: replaying it there reproduces the run. */
  tick: number;
  cmd: Command;
}

export type Unsubscribe = () => void;

/** Most build actions the session remembers for Undo (P2-D52); older ones drop off. */
export const UNDO_DEPTH = 20;

/**
 * What `undo()` would reverse now (P2-D52): a build command still waiting in the queue (it is withdrawn,
 * nothing was charged yet) or the latest applied one that is not being undone already.
 */
export type UndoTarget =
  /** `tiles`: what it would change now (its validation's `affected`), for the HUD's label. */
  | { kind: 'queued'; cmd: UndoableCommand; tiles: TileIndex[] }
  | { kind: 'applied'; record: UndoRecord };

export interface UndoOutcome {
  /** What was undone or tried; `null` when there was nothing to undo. */
  target: UndoTarget | null;
  /** The undo's validation (`refund` = money back); a withdrawn command costs and refunds nothing. */
  result: ValidationResult;
}

export class GameSession {
  #state: GameState;
  readonly #loop: FixedStepLoop;
  readonly #devCommands: boolean;
  #queue: Command[] = [];
  #log: CommandLogEntry[] = [];
  /** Build actions that may still be undone, oldest first; `pending` while their undo waits in the queue. */
  #undo: { record: UndoRecord; pending: boolean }[] = [];
  #selectedTile: TileCoord | null = null;
  readonly #changeListeners = new Set<(change: WorldChange) => void>();
  readonly #eventListeners = new Set<(events: SimEvent[]) => void>();
  /** Grows whenever the city may have changed: every applied command, run of ticks and replaced state. */
  #revision = 0;
  /** Grows when another city replaces the one in play (`replaceState`). */
  #cityKey = 0;
  #diagnostics: { revision: number; funding: string; ctx: DiagnosticsContext } | null = null;

  constructor(state: GameState, options: SessionOptions = {}) {
    this.#state = state;
    this.#loop = new FixedStepLoop(options.speed ?? 1);
    this.#devCommands = options.devCommands ?? false;
  }

  /** Read-only outside: change the world only through `dispatch`. */
  get state(): GameState {
    return this.#state;
  }

  get speed(): Speed {
    return this.#loop.speed;
  }

  /** Applied commands of this session (not saved). */
  get commandLog(): readonly CommandLogEntry[] {
    return this.#log;
  }

  /**
   * Which city of the session is in play: 0 for the one it started with, one more after every new city or
   * load (`replaceState`). The HUD's first steps look at a city afresh when it changes (P2-D49).
   */
  get cityKey(): number {
    return this.#cityKey;
  }

  /**
   * Grows whenever the city may have changed — every applied command, run of ticks and replaced state:
   * what was derived from the state at one revision holds while it stays (the diagnostics, tool previews).
   */
  get revision(): number {
    return this.#revision;
  }

  /** Commands waiting for the next tick. */
  get pendingCommands(): readonly Command[] {
    return this.#queue;
  }

  /**
   * Build actions of this session that an undo may still reverse, oldest first (P2-D52): applied in the
   * open month, at most `UNDO_DEPTH`. Session memory: not saved, cleared by a new city or a load.
   */
  get undoStack(): readonly UndoRecord[] {
    return this.#undo.map((e) => e.record);
  }

  /** How many presses of Undo have something to reverse now: queued build commands and records not being undone. */
  get undoSteps(): number {
    return this.#queue.filter(isUndoableCommand).length + this.#undo.filter((e) => !e.pending).length;
  }

  /** What `undo()` would reverse now, or `null`: the latest queued build command, else the latest record. */
  undoTarget(): UndoTarget | null {
    for (let k = this.#queue.length - 1; k >= 0; k--) {
      const cmd = this.#queue[k]!;
      if (isUndoableCommand(cmd)) return { kind: 'queued', cmd, tiles: validateCommand(this.#state, cmd).affected };
    }
    for (let k = this.#undo.length - 1; k >= 0; k--) {
      const entry = this.#undo[k]!;
      if (!entry.pending) return { kind: 'applied', record: entry.record };
    }
    return null;
  }

  /**
   * The player's Undo (P2-D52): a build command still in the queue is withdrawn (it never happens, nothing
   * was charged); otherwise the latest applied one is reversed by an `undo` command, through `dispatch` —
   * at once while paused, at the next tick while running (the HUD sees its validation now). Records go
   * strictly last-in first-out: one the world no longer matches stops the chain, with its reason.
   */
  undo(): UndoOutcome {
    const target = this.undoTarget();
    if (!target) return { target, result: rejected('nothing_to_do', 'nothing to undo') };
    if (target.kind === 'queued') {
      this.#queue.splice(this.#queue.lastIndexOf(target.cmd), 1);
      this.#emit(createWorldChange(), []);
      return { target, result: { ok: true, cost: 0, affected: [], issues: [], refund: 0 } };
    }
    const entry = this.#undo.find((e) => e.record === target.record)!;
    const result = this.dispatch({ type: 'undo', action: target.record });
    // Running: queued; the entry leaves when the tick applies it (or is free again if it fails there).
    if (result.ok && this.#undo.includes(entry)) entry.pending = true;
    return { target, result };
  }

  /** Tile picked with the inspect tool (T04); the info panel and the inspector read it (T13, T15). */
  get selectedTile(): TileCoord | null {
    return this.#selectedTile;
  }

  /** Session state like the speed, not a command. `null` or a tile off the map clears the selection. */
  selectTile(tile: TileCoord | null): void {
    this.#selectedTile = tile && inBounds(this.#state.world, tile.x, tile.y) ? { x: tile.x, y: tile.y } : null;
  }

  /**
   * The service allocation and risks of the city now (`diagnosticsContext`), made once per moment and
   * shared by the UI bridge (summary, inspector, windows, month-close alerts), the facility markers and the
   * service maps (P2-13, DECISIONS P2-D34): on a 128×128 city one allocation is ~5 ms, and a month close
   * used to make three in one frame. A moment ends with any applied command, run of ticks, load or
   * funding change (the funding is in the key, for code that sets it on the state directly).
   */
  diagnostics(): DiagnosticsContext {
    const f = this.#state.economy.funding;
    const funding = `${f.police},${f.fire},${f.education},${f.health},${f.parks},${f.waste}`;
    const known = this.#diagnostics;
    if (known && known.revision === this.#revision && known.funding === funding) return known.ctx;
    const ctx = diagnosticsContext(this.#state);
    this.#diagnostics = { revision: this.#revision, funding, ctx };
    return ctx;
  }

  /** Validation only (tool previews). */
  preview(cmd: Command): ValidationResult {
    return this.#devGate(cmd) ?? validateCommand(this.#state, cmd);
  }

  /**
   * Running: validates now and queues for the start of the next tick (it is re-validated there).
   * Paused: applies right away. Either way returns the current validation result.
   */
  dispatch(cmd: Command): ValidationResult {
    const gate = this.#devGate(cmd);
    if (gate) return gate;
    if (this.speed !== 0) {
      const result = validateCommand(this.#state, cmd);
      if (result.ok) this.#queue.push(cmd);
      return result;
    }
    const ctx: ApplyContext = { changes: createWorldChange(), events: [] };
    const tick = this.#state.tick;
    const { result, undo } = applyCommandRecorded(this.#state, cmd, ctx);
    if (result.ok) this.#log.push({ tick, cmd });
    this.#noteUndo(cmd, result.ok, undo);
    this.#emit(ctx.changes, ctx.events);
    return result;
  }

  setSpeed(speed: Speed): void {
    this.#loop.speed = speed;
  }

  /** Runs `ticks` ticks synchronously regardless of speed (tests, debug, CLI). */
  step(ticks = 1): void {
    if (!Number.isInteger(ticks) || ticks < 0) throw new RangeError(`step: ticks must be ≥ 0, got ${ticks}`);
    this.#run(ticks);
  }

  /** Called every frame with elapsed real time; runs the ticks that are due at the current speed. */
  advance(dtMs: number): number {
    const ticks = this.#loop.advance(dtMs);
    this.#run(ticks);
    return ticks;
  }

  onChange(listener: (change: WorldChange) => void): Unsubscribe {
    this.#changeListeners.add(listener);
    return () => this.#changeListeners.delete(listener);
  }

  onEvents(listener: (events: SimEvent[]) => void): Unsubscribe {
    this.#eventListeners.add(listener);
    return () => this.#eventListeners.delete(listener);
  }

  /** New game or load: drops queued commands and the log, tells listeners to rebuild everything. */
  replaceState(next: GameState): void {
    this.#state = next;
    this.#cityKey += 1;
    this.#queue = [];
    this.#log = [];
    this.#undo = [];
    this.#selectedTile = null;
    this.#emit(fullWorldChange(), []);
  }

  #run(ticks: number): void {
    if (ticks === 0) return;
    const changes = createWorldChange();
    const events: SimEvent[] = [];
    for (let i = 0; i < ticks; i++) {
      const tick = this.#state.tick;
      const commands = this.#queue;
      this.#queue = [];
      const result = stepTick(this.#state, commands);
      for (const { cmd, result: outcome, undo } of result.commands) {
        if (outcome.ok) this.#log.push({ tick, cmd });
        this.#noteUndo(cmd, outcome.ok, undo);
      }
      mergeChanges(changes, result.changes);
      events.push(...result.events);
    }
    // A month close ends the undo of everything applied before it (the undo itself would refuse).
    const month = monthIndexOf(this.#state.tick);
    if (this.#undo.some((e) => monthIndexOf(e.record.tick) !== month)) {
      this.#undo = this.#undo.filter((e) => monthIndexOf(e.record.tick) === month);
    }
    this.#emit(changes, events);
  }

  /** Keeps the undo stack in step with an applied (or refused) command. */
  #noteUndo(cmd: Command, ok: boolean, record: UndoRecord | null): void {
    if (cmd.type === 'undo') {
      const k = this.#undoEntryOf(cmd.action);
      if (k < 0) return;
      if (ok) this.#undo.splice(k, 1);
      else this.#undo[k]!.pending = false;
      return;
    }
    if (!ok || !record) return;
    this.#undo.push({ record, pending: false });
    if (this.#undo.length > UNDO_DEPTH) this.#undo.splice(0, this.#undo.length - UNDO_DEPTH);
  }

  /** The entry an `undo` command names: the same record, or an equal copy (the debug console), latest first. */
  #undoEntryOf(action: UndoRecord): number {
    for (let k = this.#undo.length - 1; k >= 0; k--) if (this.#undo[k]!.record === action) return k;
    const json = JSON.stringify(action);
    for (let k = this.#undo.length - 1; k >= 0; k--) if (JSON.stringify(this.#undo[k]!.record) === json) return k;
    return -1;
  }

  #emit(changes: WorldChange, events: SimEvent[]): void {
    this.#revision += 1;
    if (!isEmptyChange(changes)) for (const listener of this.#changeListeners) listener(changes);
    if (events.length > 0) for (const listener of this.#eventListeners) listener(events);
  }

  #devGate(cmd: Command): ValidationResult | null {
    const type = (cmd as { type?: unknown } | null)?.type;
    if (typeof type !== 'string') return null;
    const handler = getCommandHandler(type as Command['type']);
    return handler?.devOnly && !this.#devCommands ? rejected('dev_only') : null;
  }
}
