import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Scene } from '@babylonjs/core/scene';
import { describe, expect, it } from 'vitest';
import { createWorldChange, type WorldChange } from '../core/events.ts';
import { blankGame, stampPlaceable } from '../core/rules/test-helpers.ts';
import { markTileDirty } from '../core/world/chunks.ts';
import { idx, PipeCode } from '../core/world/world.ts';
import { buildUnderground, pipeLinks, UndergroundLayer } from './underground.ts';

describe('the Underground view (P4-06)', () => {
  it('pipes link by side like roads; a broken tile and a water building are drawn too; nothing without pipes or water buildings', () => {
    const state = blankGame();
    expect(buildUnderground(state)).toBeNull();
    for (let x = 4; x < 9; x++) state.world.pipe[idx(state.world, x, 10)] = PipeCode.Pipe;
    state.world.pipe[idx(state.world, 6, 11)] = PipeCode.Broken;
    expect(pipeLinks(state.world, 6, 10)).toEqual([false, true, true, true]);
    expect(pipeLinks(state.world, 4, 10)).toEqual([false, true, false, false]);
    const pipes = buildUnderground(state)!;
    stampPlaceable(state, 'water_pump', 9, 10);
    expect(buildUnderground(state)!.indices.length).toBeGreaterThan(pipes.indices.length);
  });

  it('is built only while shown and follows the pipes', () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const state = blankGame();
    state.world.pipe[idx(state.world, 5, 5)] = PipeCode.Pipe;
    let listener: ((c: WorldChange) => void) | null = null;
    const layer = new UndergroundLayer(scene, { state, onChange: (cb) => ((listener = cb), () => {}) });
    expect(layer.builds).toBe(0);
    layer.setVisible(true);
    expect(layer.builds).toBe(1);
    expect(scene.getMeshByName('underground')!.isEnabled()).toBe(true);
    // A pipe laid while it is shown: rebuilt at once.
    state.world.pipe[idx(state.world, 6, 5)] = PipeCode.Pipe;
    const change = createWorldChange();
    markTileDirty(change.dirty, state.world, 'networks', idx(state.world, 6, 5));
    listener!(change);
    expect(layer.builds).toBe(2);
    // Hidden: a change waits until it is shown again.
    layer.setVisible(false);
    expect(scene.getMeshByName('underground')!.isEnabled()).toBe(false);
    listener!(change);
    expect(layer.builds).toBe(2);
    layer.setVisible(true);
    expect(layer.builds).toBe(3);
    layer.dispose();
    engine.dispose();
  });
});
