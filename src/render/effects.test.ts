import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Scene } from '@babylonjs/core/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { fullWorldChange, type SimEvent, type WorldChange } from '../core/events.ts';
import { applyCommand } from '../core/rules/apply.ts';
import type { Command } from '../core/rules/commands.ts';
import { blankGame, newContext } from '../core/rules/test-helpers.ts';
import type { GameState } from '../core/state.ts';
import type { TileRect } from '../core/types.ts';
import { EFFECT_STYLES, GrowthEffects, MAX_EFFECTS, puffAt, puffCount, type Effect } from './effects.ts';

describe('puffAt', () => {
  const effect: Effect = { kind: 'demolish', rect: { x: 10, y: 20, w: 2, h: 2 }, start: 0, seed: 3 };

  it('drifts out and up, grows and fades to nothing by the end of its life', () => {
    expect(puffCount(effect)).toBe(EFFECT_STYLES.demolish.puffs * 2);
    for (let j = 0; j < puffCount(effect); j++) {
      const a = puffAt(effect, j, 0);
      const b = puffAt(effect, j, 0.5);
      const c = puffAt(effect, j, 1);
      const dist = (p: { x: number; z: number }): number => Math.hypot(p.x - 11, p.z - 21);
      expect(dist(b)).toBeGreaterThan(dist(a));
      expect(b.y).toBeGreaterThan(a.y);
      expect(b.radius).toBeGreaterThan(a.radius);
      expect(a.alpha).toBeCloseTo(EFFECT_STYLES.demolish.alpha, 6);
      expect(b.alpha).toBeLessThan(a.alpha);
      expect(c.alpha).toBe(0);
      expect(dist(a)).toBeLessThan(1); // starts over the footprint
    }
  });

  it('is pure', () => {
    expect(puffAt(effect, 4, 0.3)).toEqual(puffAt({ ...effect }, 4, 0.3));
    expect(puffAt(effect, 4, 0.3)).not.toEqual(puffAt({ ...effect, seed: 4 }, 4, 0.3));
  });
});

describe('GrowthEffects', () => {
  let engine: NullEngine | null = null;
  afterEach(() => {
    engine?.dispose();
    engine = null;
  });

  function setup(state: GameState, footprints = new Map<number, TileRect>()) {
    engine = new NullEngine();
    const scene = new Scene(engine);
    const changes = new Set<(c: WorldChange) => void>();
    const events = new Set<(e: SimEvent[]) => void>();
    let clock = 1000;
    const session = {
      state,
      onChange(cb: (c: WorldChange) => void) {
        changes.add(cb);
        return () => changes.delete(cb);
      },
      onEvents(cb: (e: SimEvent[]) => void) {
        events.add(cb);
        return () => events.delete(cb);
      },
    };
    const fx = new GrowthEffects(scene, session, { footprintOf: (id) => footprints.get(id), now: () => clock });
    return {
      scene,
      fx,
      emit(c: WorldChange, e: SimEvent[] = []) {
        for (const cb of changes) cb(c);
        if (e.length > 0) for (const cb of events) cb(e);
      },
      tick(ms: number) {
        clock += ms;
        fx.update(clock);
      },
    };
  }

  const run = (state: GameState, cmd: Command): WorldChange => {
    const ctx = newContext();
    expect(applyCommand(state, cmd, ctx).ok).toBe(true);
    return ctx.changes;
  };

  it('puffs dust where a building appears or goes, sparkles on upgrades, and melts away in ~0.5 s', () => {
    const state = blankGame({ funds: 1_000_000 });
    const footprints = new Map<number, TileRect>();
    const { fx, emit, tick } = setup(state, footprints);
    tick(0);
    expect(fx.host.isEnabled()).toBe(false);

    emit(run(state, { type: 'debugSpawnBuilding', kind: 'R', x: 10, y: 10, w: 2 }));
    expect(fx.spawned).toBe(1);
    tick(16);
    expect(fx.host.isEnabled()).toBe(true);
    expect(fx.host.thinInstanceCount).toBe(EFFECT_STYLES.build.puffs * 2);

    const id = state.buildings.at(-1)!.id;
    footprints.set(id, { x: 10, y: 10, w: 2, h: 2 });
    emit(run(state, { type: 'bulldoze', rect: { x: 10, y: 10, w: 1, h: 1 } }));
    const building = { id: 7, kind: 'C' as const, x: 3, y: 3, w: 1 as const, h: 1 as const, stage: 2 as const, developer: 'Cs2' as const };
    emit(run(state, { type: 'setTaxRate', zone: 'R', rate: 8 }), [{ kind: 'buildingUpgraded', building, from: 1 }]);
    expect(fx.spawned).toBe(3);
    tick(16);
    expect(fx.active).toBe(3);

    tick(700);
    expect(fx.active).toBe(0);
    expect(fx.host.isEnabled()).toBe(false);
  });

  it('a merge shows only the new building; a new game clears everything; the oldest effect gives way', () => {
    const state = blankGame({ funds: 1_000_000 });
    const footprints = new Map<number, TileRect>([[1, { x: 10, y: 10, w: 1, h: 1 }]]);
    const { fx, emit, tick } = setup(state, footprints);
    // Building 1 was replaced by a 2×2 over its lot in the same batch.
    const change = run(state, { type: 'debugSpawnBuilding', kind: 'C', x: 10, y: 10, w: 2 });
    change.buildingsRemoved.push(1);
    emit(change);
    expect(fx.spawned).toBe(1);

    for (let k = 0; k < MAX_EFFECTS + 5; k++) fx.spawn('build', { x: k % 30, y: 1, w: 1, h: 1 });
    expect(fx.active).toBe(MAX_EFFECTS);
    emit(fullWorldChange());
    tick(1);
    expect(fx.active).toBe(0);
    expect(fx.host.isEnabled()).toBe(false);
  });
});
