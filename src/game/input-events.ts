// Typed tile/pointer events of the game input (src/game/input.ts). Tools (T04) subscribe with
// `input.on('tileDown', …)`; this file has no DOM or Babylon code so tools and tests can import it.

import type { Unsubscribe } from './session.ts';

export interface TilePointerEvent {
  /** Tile under the pointer, clamped to the map (dragging past the edge keeps the edge tile). */
  x: number;
  y: number;
  /** Whether the pointer is actually over the map. */
  inside: boolean;
  /** Pointer position in CSS pixels relative to the canvas. */
  screenX: number;
  screenY: number;
  shift: boolean;
  ctrl: boolean;
  alt: boolean;
}

export interface InputEvents {
  /** Tile under the pointer changed; `null` when the pointer is off the map or the canvas. */
  tileHover: TilePointerEvent | null;
  /** LMB pressed over the map. */
  tileDown: TilePointerEvent;
  /** LMB held and the tile under the pointer (or a modifier key) changed. */
  tileDrag: TilePointerEvent;
  /** LMB released after a `tileDown`. */
  tileUp: TilePointerEvent;
  /** An LMB drag was interrupted (pointer cancelled, window lost focus): drop it, do not apply. */
  dragCancel: undefined;
  /** RMB pressed and released without dragging. */
  rightClick: TilePointerEvent;
  /** Any pointer move over the canvas (tooltips follow it). */
  pointerMove: TilePointerEvent;
}

export type InputEventType = keyof InputEvents;

export interface GameInput {
  on<K extends InputEventType>(type: K, listener: (event: InputEvents[K]) => void): Unsubscribe;
  /** Hotkey by `KeyboardEvent.code` ('KeyR', 'Digit1', 'Escape'). Repeats and typing in inputs are ignored. */
  bindKey(code: string, handler: (event: KeyboardEvent) => void): Unsubscribe;
  /** Last hovered tile, `null` off the map. */
  readonly hover: TilePointerEvent | null;
  /** An LMB drag is in progress. */
  readonly dragging: boolean;
  dispose(): void;
}

type Listener<K extends InputEventType> = (event: InputEvents[K]) => void;

export interface Emitter {
  on<K extends InputEventType>(type: K, listener: Listener<K>): Unsubscribe;
  emit<K extends InputEventType>(type: K, event: InputEvents[K]): void;
  clear(): void;
}

/** Minimal typed event hub; listeners run synchronously in subscription order. */
export function createEmitter(): Emitter {
  // Stored untyped per event name; `on`/`emit` keep the pairing type-safe for callers.
  const listeners = new Map<InputEventType, Set<(event: never) => void>>();
  return {
    on(type, listener) {
      let set = listeners.get(type);
      if (!set) listeners.set(type, (set = new Set()));
      const entry = listener as (event: never) => void;
      set.add(entry);
      return () => set.delete(entry);
    },
    emit(type, event) {
      for (const listener of listeners.get(type) ?? []) (listener as Listener<typeof type>)(event);
    },
    clear() {
      listeners.clear();
    },
  };
}
