import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Scene } from '@babylonjs/core/scene';
import { describe, expect, it } from 'vitest';
import { createLighting } from './lighting.ts';
import { GraphicsControl } from './post.ts';
import { loadGraphics, type GraphicsSettings, type SettingsStorage } from './quality.ts';

function setup(initial?: GraphicsSettings) {
  const engine = new NullEngine();
  // NullEngine always reports 1; report what was set instead. A high-DPI screen renders at 2×.
  let level = 0.5;
  engine.getHardwareScalingLevel = () => level;
  engine.setHardwareScalingLevel = (next: number) => {
    level = next;
  };
  const scene = new Scene(engine);
  const camera = new ArcRotateCamera('cam', 0, 1, 10, Vector3.Zero(), scene);
  const lighting = createLighting(scene);
  const data = new Map<string, string>();
  const storage: SettingsStorage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
  const control = new GraphicsControl({ engine, camera, lighting }, { ...(initial ? { initial } : {}), storage });
  return { engine, camera, lighting, storage, control };
}

describe('GraphicsControl', () => {
  it('starts on high: shadows on, full device resolution, no post effects', () => {
    const { engine, camera, lighting, control } = setup();
    expect(control.settings).toEqual({ quality: 'high', tiltShift: false });
    expect(lighting.shadowsEnabled).toBe(true);
    expect(engine.getHardwareScalingLevel()).toBe(0.5);
    expect(camera._postProcesses.filter(Boolean)).toHaveLength(0);
  });

  it('low drops shadows, post effects and the extra resolution; high brings them back', () => {
    const { engine, camera, lighting, control } = setup({ quality: 'high', tiltShift: true });
    expect(control.tiltShiftActive).toBe(true);
    expect(camera._postProcesses.filter(Boolean)).toHaveLength(2);
    control.set({ quality: 'low' });
    expect(lighting.shadowsEnabled).toBe(false);
    expect(engine.getHardwareScalingLevel()).toBe(1);
    expect(control.tiltShiftActive).toBe(false);
    expect(camera._postProcesses.filter(Boolean)).toHaveLength(0);
    // Tilt-shift stays asked for and comes back with high.
    expect(control.settings.tiltShift).toBe(true);
    control.set({ quality: 'high' });
    expect(lighting.shadowsEnabled).toBe(true);
    expect(engine.getHardwareScalingLevel()).toBe(0.5);
    expect(control.tiltShiftActive).toBe(true);
  });

  it('keeps changes in the storage and tells subscribers', () => {
    const { storage, control } = setup();
    const seen: GraphicsSettings[] = [];
    const off = control.subscribe((s) => seen.push(s));
    control.set({ tiltShift: true });
    control.set({ tiltShift: true }); // no change, no event
    control.set({ quality: 'low' });
    off();
    control.set({ quality: 'high' });
    expect(seen).toEqual([
      { quality: 'high', tiltShift: false },
      { quality: 'high', tiltShift: true },
      { quality: 'low', tiltShift: true },
    ]);
    expect(loadGraphics(storage)).toEqual({ quality: 'high', tiltShift: true });
  });

  it('removes its passes on dispose', () => {
    const { camera, control } = setup({ quality: 'high', tiltShift: true });
    control.dispose();
    expect(camera._postProcesses.filter(Boolean)).toHaveLength(0);
  });
});
