// Graphics settings of this browser (T18, D-45): the quality level and the optional tilt-shift. They
// are a client setting kept in localStorage, never part of a save. Pure: storage is injected.

export type GraphicsQuality = 'low' | 'high';

export interface GraphicsSettings {
  /** `high`: shadows and post effects; `low`: neither, and CSS-pixel resolution on high-DPI screens. */
  readonly quality: GraphicsQuality;
  /** Miniature look: blur towards the top and bottom of the screen (only on `high`). */
  readonly tiltShift: boolean;
}

export const DEFAULT_GRAPHICS: GraphicsSettings = { quality: 'high', tiltShift: false };
export const GRAPHICS_STORAGE_KEY = 'city-builder:graphics';

export function isGraphicsQuality(value: unknown): value is GraphicsQuality {
  return value === 'low' || value === 'high';
}

/** Settings from their stored JSON; anything missing or malformed falls back to the defaults. */
export function parseGraphics(text: string | null | undefined): GraphicsSettings {
  if (!text) return DEFAULT_GRAPHICS;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return DEFAULT_GRAPHICS;
  }
  if (typeof raw !== 'object' || raw === null) return DEFAULT_GRAPHICS;
  const { quality, tiltShift } = raw as Record<string, unknown>;
  return {
    quality: isGraphicsQuality(quality) ? quality : DEFAULT_GRAPHICS.quality,
    tiltShift: typeof tiltShift === 'boolean' ? tiltShift : DEFAULT_GRAPHICS.tiltShift,
  };
}

export type SettingsStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** The browser's localStorage, or `null` where there is none or it is blocked (private modes). */
export function browserSettingsStorage(): SettingsStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadGraphics(storage: SettingsStorage | null): GraphicsSettings {
  try {
    return parseGraphics(storage?.getItem(GRAPHICS_STORAGE_KEY));
  } catch {
    return DEFAULT_GRAPHICS;
  }
}

/** Best effort: a full or blocked storage only forgets the setting. */
export function saveGraphics(storage: SettingsStorage | null, settings: GraphicsSettings): void {
  try {
    storage?.setItem(GRAPHICS_STORAGE_KEY, JSON.stringify({ quality: settings.quality, tiltShift: settings.tiltShift }));
  } catch {
    // ignored
  }
}
