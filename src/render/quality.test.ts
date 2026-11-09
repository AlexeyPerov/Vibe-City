import { describe, expect, it } from 'vitest';
import { DEFAULT_GRAPHICS, GRAPHICS_STORAGE_KEY, loadGraphics, parseGraphics, saveGraphics, type SettingsStorage } from './quality.ts';

function memoryStorage(): SettingsStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

describe('graphics settings', () => {
  it('defaults to high quality without tilt-shift', () => {
    expect(DEFAULT_GRAPHICS).toEqual({ quality: 'high', tiltShift: false });
    expect(parseGraphics(null)).toEqual(DEFAULT_GRAPHICS);
    expect(loadGraphics(null)).toEqual(DEFAULT_GRAPHICS);
  });

  it('falls back field by field on malformed data', () => {
    expect(parseGraphics('not json')).toEqual(DEFAULT_GRAPHICS);
    expect(parseGraphics('[1]')).toEqual(DEFAULT_GRAPHICS);
    expect(parseGraphics('{"quality":"ultra","tiltShift":true}')).toEqual({ quality: 'high', tiltShift: true });
    expect(parseGraphics('{"quality":"low","tiltShift":"yes"}')).toEqual({ quality: 'low', tiltShift: false });
  });

  it('round-trips through the storage under its own key', () => {
    const storage = memoryStorage();
    saveGraphics(storage, { quality: 'low', tiltShift: true });
    expect([...storage.data.keys()]).toEqual([GRAPHICS_STORAGE_KEY]);
    expect(loadGraphics(storage)).toEqual({ quality: 'low', tiltShift: true });
  });

  it('survives a storage that throws', () => {
    const broken: SettingsStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('full');
      },
    };
    expect(loadGraphics(broken)).toEqual(DEFAULT_GRAPHICS);
    expect(() => saveGraphics(broken, DEFAULT_GRAPHICS)).not.toThrow();
  });
});
