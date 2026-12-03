import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Scene } from '@babylonjs/core/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { fullWorldChange, type SimEvent, type WorldChange } from '../core/events.ts';
import { blankGame, stampBuilding } from '../core/rules/test-helpers.ts';
import type { GameState } from '../core/state.ts';
import { BLAST_MS, blastDiscs, CityVfx, FIRE_MS, fireDiscs, flameStrength, MAX_BLASTS, MAX_FIRES, PLUMES, smokeStrength, stackDiscs, STACK_PUFFS, type Fire } from './vfx.ts';

const fire = (outcome: Fire['outcome']): Fire => ({ rect: { x: 10, y: 10, w: 1, h: 1 }, height: 0.8, outcome, start: 0, seed: 1 });

describe('fire discs', () => {
  it('burn a few seconds over the building and leave nothing after', () => {
    const f = fire('damaged');
    expect(fireDiscs(f, -1)).toEqual([]);
    expect(fireDiscs(f, FIRE_MS)).toEqual([]);
    const mid = fireDiscs(f, FIRE_MS * 0.4);
    expect(mid.length).toBeGreaterThan(10);
    for (const d of mid) {
      expect(Math.abs(d.x - 10.5)).toBeLessThan(1);
      expect(Math.abs(d.z - 10.5)).toBeLessThan(1);
      expect(d.y).toBeGreaterThan(0.3);
      expect(d.a).toBeGreaterThanOrEqual(0);
      expect(d.a).toBeLessThanOrEqual(1);
    }
  });

  it('end as the simulation decided: put out sooner and lighter than a building that burns out', () => {
    expect(flameStrength('extinguished', 0.3)).toBe(1);
    expect(flameStrength('extinguished', 0.75)).toBe(0);
    expect(flameStrength('damaged', 0.75)).toBeGreaterThan(0);
    expect(smokeStrength(0)).toBe(0);
    expect(smokeStrength(0.5)).toBe(1);
    const late = 0.8 * FIRE_MS;
    const grey = (o: Fire['outcome']): number => {
      const smoke = fireDiscs(fire(o), late).filter((d) => d.r === d.g);
      return smoke.reduce((s, d) => s + d.r, 0) / smoke.length;
    };
    expect(grey('extinguished')).toBeGreaterThan(grey('damaged'));
  });

  it('a stack lets a few puffs of light smoke drift up', () => {
    const discs = stackDiscs({ id: 3, x: 5, y: 3.5, z: 5, kind: 'waste_to_energy' }, 1234);
    expect(discs).toHaveLength(PLUMES.waste_to_energy.puffs);
    for (const d of discs) {
      expect(d.y).toBeGreaterThanOrEqual(3.5);
      expect(d.r).toBeGreaterThan(0.6);
    }
  });

  it('power plants smoke in their own plumes (P3-12): coal dark and large, gas pale and thin', () => {
    const plume = (kind: 'coal_plant' | 'oil_plant' | 'gas_plant') => stackDiscs({ id: 9, x: 5, y: 5, z: 5, kind }, 2000);
    const mean = (ds: readonly { r: number; radius: number }[], f: (d: { r: number; radius: number }) => number): number => ds.reduce((s, d) => s + f(d), 0) / ds.length;
    const coal = plume('coal_plant');
    const oil = plume('oil_plant');
    const gas = plume('gas_plant');
    expect(coal).toHaveLength(STACK_PUFFS);
    for (const k of ['coal_plant', 'oil_plant', 'gas_plant', 'waste_to_energy'] as const) expect(PLUMES[k].puffs).toBeLessThanOrEqual(STACK_PUFFS);
    expect(mean(coal, (d) => d.r)).toBeLessThan(mean(oil, (d) => d.r));
    expect(mean(oil, (d) => d.r)).toBeLessThan(mean(gas, (d) => d.r));
    expect(mean(coal, (d) => d.radius)).toBeGreaterThan(mean(gas, (d) => d.radius));
  });
});

describe('CityVfx', () => {
  let engine: NullEngine | null = null;
  afterEach(() => {
    engine?.dispose();
    engine = null;
  });

  function setup(state: GameState) {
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
    const vfx = new CityVfx(scene, session, { now: () => clock, heightOf: () => 1 });
    return {
      vfx,
      emit(c: WorldChange | null, e: SimEvent[] = []) {
        if (c) for (const cb of changes) cb(c);
        for (const cb of events) cb(e);
      },
      tick(ms: number) {
        clock += ms;
        vfx.update(clock);
      },
    };
  }

  it('shows the month’s fire where it broke out, bounded, and clears on a new game', () => {
    const state = blankGame();
    const b = stampBuilding(state, { kind: 'R', x: 8, y: 8, state: 'abandoned', abandonCause: 'fire' });
    const { vfx, emit, tick } = setup(state);
    tick(0);
    expect(vfx.host.isEnabled()).toBe(false);
    emit(null, [{ kind: 'localFire', fire: { buildingId: b.id, tile: 8 * 32 + 8, outcome: 'damaged', cause: 'random', chance: 0.1, flammability: 45, strength: 0, extinguishChance: 0 } }]);
    expect(vfx.started).toBe(1);
    tick(500);
    expect(vfx.host.isEnabled()).toBe(true);
    expect(vfx.fires[0]?.rect).toEqual({ x: 8, y: 8, w: 1, h: 1 });
    for (let k = 0; k < MAX_FIRES + 2; k++) vfx.ignite({ x: k, y: 1, w: 1, h: 1 }, 1, 'extinguished');
    expect(vfx.fires).toHaveLength(MAX_FIRES);
    emit(fullWorldChange());
    tick(16);
    expect(vfx.fires).toHaveLength(0);
    expect(vfx.host.isEnabled()).toBe(false);
    vfx.ignite({ x: 1, y: 1, w: 1, h: 1 }, 1, 'damaged');
    tick(FIRE_MS + 10);
    expect(vfx.fires).toHaveLength(0);
    vfx.dispose();
  });
});

describe('network incidents (P4-06)', () => {
  it('an explosion flashes, then a dark plume lingers and goes; a spark and a fountain are short; all end in their time', () => {
    const rect = { x: 10, y: 10, w: 4, h: 4 };
    const explosion = { kind: 'explosion' as const, rect, start: 0, seed: 1 };
    const early = blastDiscs(explosion, 200);
    expect(early.some((d) => d.r === 1 && d.a > 0.5)).toBe(true); // fire in the flash
    const late = blastDiscs(explosion, BLAST_MS.explosion * 0.6);
    expect(late.every((d) => d.r === d.g && d.r < 0.5)).toBe(true); // only dark smoke left
    expect(blastDiscs(explosion, BLAST_MS.explosion)).toEqual([]);
    for (const kind of ['spark', 'burst'] as const) {
      const b = { kind, rect: { x: 3, y: 4, w: 1, h: 1 }, start: 0, seed: 2 };
      expect(blastDiscs(b, BLAST_MS[kind] / 3).length).toBeGreaterThan(0);
      expect(blastDiscs(b, BLAST_MS[kind])).toEqual([]);
      for (const d of blastDiscs(b, BLAST_MS[kind] / 3)) expect(Math.abs(d.x - 3.5)).toBeLessThan(0.6);
    }
    expect(BLAST_MS.spark).toBeLessThan(BLAST_MS.burst);
  });

  it('CityVfx shows the events of the close, at most MAX_BLASTS at once, and clears on a new game', () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const state = blankGame();
    let onEvents: ((e: SimEvent[]) => void) | null = null;
    let onChange: ((c: WorldChange) => void) | null = null;
    const session = {
      state,
      onChange: (cb: (c: WorldChange) => void) => ((onChange = cb), () => {}),
      onEvents: (cb: (e: SimEvent[]) => void) => ((onEvents = cb), () => {}),
    };
    const vfx = new CityVfx(scene, session, { now: () => 0 });
    onEvents!([{ kind: 'plantExploded', buildingId: 1, rect: { x: 1, y: 1, w: 4, h: 4 } }]);
    onEvents!(Array.from({ length: MAX_BLASTS + 3 }, (_, k): SimEvent => ({ kind: k % 2 ? 'lineSparked' : 'pipeBurst', tile: k })));
    expect(vfx.blasts).toHaveLength(MAX_BLASTS);
    // The explosion keeps its place; sparks gave way to bursts first.
    expect(vfx.blasts.filter((b) => b.kind === 'explosion')).toHaveLength(1);
    onEvents!(Array.from({ length: MAX_BLASTS }, (_, k): SimEvent => ({ kind: 'pipeBurst', tile: 100 + k })));
    expect(vfx.blasts.filter((b) => b.kind === 'explosion')).toHaveLength(1);
    expect(vfx.blasts.filter((b) => b.kind === 'spark')).toHaveLength(0);
    onChange!(fullWorldChange());
    expect(vfx.blasts).toHaveLength(0);
    vfx.dispose();
    engine.dispose();
  });
});
