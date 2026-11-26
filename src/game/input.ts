// Mouse and keyboard → camera moves, game hotkeys and tile events for the tools (T04).
//
// Buttons: LMB is the tools' (tileDown → tileDrag* → tileUp); RMB/MMB drag pans; an RMB press
// released without moving more than DRAG_THRESHOLD_PX is a `rightClick` (cancels a tool drag).
// Wheel zooms at the cursor (smoothed); WASD/arrows pan at a constant screen speed.
// Keys are matched by `KeyboardEvent.code`, so they work on any keyboard layout; an event without a
// code (some automation tools send only `key`) falls back to the key's US-layout code (`keyCodeOf`).

import type { Renderer } from '../render/renderer.ts';
import { createEmitter, type GameInput, type TilePointerEvent } from './input-events.ts';
import type { Speed } from './loop.ts';
import type { GameSession } from './session.ts';

export type { GameInput, InputEvents, InputEventType, TilePointerEvent } from './input-events.ts';

/** Pointer travel (CSS px) that turns an RMB/MMB press into a pan. */
export const DRAG_THRESHOLD_PX = 4;
/** Keyboard pan speed, CSS px per second. */
export const KEY_PAN_SPEED = 900;
/** Wheel: zoom factor per pixel of `deltaY`, and the smoothing time constant. */
const WHEEL_ZOOM_PER_PX = 0.0015;
const WHEEL_SMOOTH_MS = 70;

const PAN_KEYS: Record<string, readonly [number, number]> = {
  KeyW: [0, -1],
  ArrowUp: [0, -1],
  KeyS: [0, 1],
  ArrowDown: [0, 1],
  KeyA: [-1, 0],
  ArrowLeft: [-1, 0],
  KeyD: [1, 0],
  ArrowRight: [1, 0],
};

/** `[`: one step slower, never below 1x (pause is Space). `]`: one step faster, from pause too. */
export function stepSpeed(speed: Speed, direction: -1 | 1): Speed {
  if (direction < 0) return speed === 0 ? 0 : (Math.max(1, speed - 1) as Speed);
  return Math.min(3, speed + 1) as Speed;
}

/** `KeyboardEvent.location` of the numeric keypad. */
const NUMPAD_LOCATION = 3;

/** `KeyboardEvent.key` values (other than letters and digits) and the US-layout code they stand for. */
const KEY_CODES: Readonly<Record<string, string>> = {
  ' ': 'Space',
  Spacebar: 'Space',
  '[': 'BracketLeft',
  '{': 'BracketLeft',
  ']': 'BracketRight',
  '}': 'BracketRight',
  '-': 'Minus',
  _: 'Minus',
  '=': 'Equal',
  '+': 'Equal', // Shift+= on a US layout
  Escape: 'Escape',
  Esc: 'Escape',
  Up: 'ArrowUp',
  Down: 'ArrowDown',
  Left: 'ArrowLeft',
  Right: 'ArrowRight',
};

/** Keys of the numeric keypad by `key`. */
const NUMPAD_CODES: Readonly<Record<string, string>> = { '-': 'NumpadSubtract', '+': 'NumpadAdd' };

/**
 * The layout-independent key of a keyboard event: its `code` when the browser gives one (a real
 * keyboard always does), else — for a synthetic event with an empty or `Unidentified` code — the code
 * its `key` has on a US layout: letters, digits (numpad ones by `location`), `-` `=` `+`, Space, `[` `]`,
 * the arrows, Esc and F-keys. `null` when neither says which key it is.
 */
export function keyCodeOf(e: Pick<KeyboardEvent, 'code' | 'key' | 'location'>): string | null {
  if (e.code && e.code !== 'Unidentified') return e.code;
  const key = e.key ?? '';
  const numpad = e.location === NUMPAD_LOCATION;
  if (/^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return numpad ? `Numpad${key}` : `Digit${key}`;
  if (numpad && key in NUMPAD_CODES) return NUMPAD_CODES[key]!;
  if (/^(Arrow(Up|Down|Left|Right)|F([1-9]|1[0-2]))$/.test(key)) return key;
  return KEY_CODES[key] ?? null;
}

type ShortcutEvent = Pick<KeyboardEvent, 'code' | 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

/**
 * Ctrl or ⌘ with one letter and nothing else, matched like the browser's own shortcuts: by the letter the
 * layout types, and by the physical key (`Key<L>`) on a layout without Latin letters.
 */
function isCommandLetter(e: ShortcutEvent, letter: string): boolean {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return false;
  const key = e.key ?? '';
  if (/^[a-z]$/i.test(key)) return key.toLowerCase() === letter;
  return e.code === `Key${letter.toUpperCase()}`;
}

/**
 * Ctrl+Z (⌘Z on a Mac): the HUD's Undo (DECISIONS P2-D52). With Shift (redo elsewhere) or Alt it is not
 * Undo.
 */
export function isUndoShortcut(e: ShortcutEvent): boolean {
  return isCommandLetter(e, 'z');
}

/**
 * Ctrl+S (⌘S on a Mac): quick save (DECISIONS P2-D62), taken from the browser's "Save page as". With
 * Shift or Alt it is not quick save.
 */
export function isQuickSaveShortcut(e: ShortcutEvent): boolean {
  return isCommandLetter(e, 's');
}

/** Keys typed into form fields or editable content are not game hotkeys. */
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as { tagName?: string; isContentEditable?: boolean } | null;
  if (!el || typeof el.tagName !== 'string') return false;
  return el.isContentEditable === true || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName.toUpperCase());
}

/** Inputs that take typed text; a slider, check box or button does not. */
const TEXT_INPUT_TYPES: readonly string[] = ['', 'text', 'search', 'email', 'url', 'tel', 'password', 'number'];

/**
 * A field the player types text into (a text input, a text area, editable content): its own shortcuts
 * stay the browser's. Narrower than `isTypingTarget` — a funding slider with the focus is not one.
 */
export function isTextField(target: EventTarget | null): boolean {
  const el = target as { tagName?: string; isContentEditable?: boolean; type?: unknown } | null;
  if (!el || typeof el.tagName !== 'string') return false;
  if (el.isContentEditable === true) return true;
  const tag = el.tagName.toUpperCase();
  if (tag === 'TEXTAREA') return true;
  return tag === 'INPUT' && TEXT_INPUT_TYPES.includes(typeof el.type === 'string' ? el.type.toLowerCase() : '');
}

/** Keys a focused slider takes itself: they move it. */
const SLIDER_KEYS: ReadonlySet<string> = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);
/** Keys a focused check box, radio button or input button takes itself: they press or pick it. */
const PRESS_KEYS: ReadonlySet<string> = new Set([' ', 'Spacebar', 'Enter']);

/**
 * The key is the focused field's own, not a game hotkey (P3-18 playtest observation 1). A text field, a
 * select or editable content takes every key; a slider only the keys that move it — a funding or tax slider
 * keeps the focus after a drag (HUD buttons do not take it), and Space, Esc, the tool keys and Ctrl+Z must
 * still reach the game; a check box, radio button or input button only Space and Enter (a radio group also
 * the arrows).
 */
export function isFieldKey(target: EventTarget | null, e: { key: string }): boolean {
  if (isTextField(target)) return true;
  if (!isTypingTarget(target)) return false;
  const el = target as unknown as { tagName: string; type?: unknown };
  if (el.tagName.toUpperCase() !== 'INPUT') return true; // a select
  const type = typeof el.type === 'string' ? el.type.toLowerCase() : '';
  if (type === 'range') return SLIDER_KEYS.has(e.key);
  if (type === 'radio') return PRESS_KEYS.has(e.key) || SLIDER_KEYS.has(e.key);
  return PRESS_KEYS.has(e.key);
}

export function createInput(canvas: HTMLCanvasElement, session: GameSession, renderer: Renderer): GameInput {
  const { camera } = renderer;
  const { on, emit, clear } = createEmitter();
  const keyBindings = new Map<string, (event: KeyboardEvent) => void>();
  const held = new Set<string>();
  const mods = { shift: false, ctrl: false, alt: false };
  let pointer: { x: number; y: number } | null = null;
  let buttons = 0;
  let hover: TilePointerEvent | null = null;
  let dragTile: TilePointerEvent | null = null;
  let pan: { button: number; startX: number; startY: number; lastX: number; lastY: number; moved: boolean } | null = null;
  let zoomPending = 0;
  let zoomAnchor = { x: 0, y: 0 };
  let cameraVersion = camera.version;
  let resumeSpeed: Speed = session.speed === 0 ? 1 : session.speed;

  /** Tile event for the current pointer (clamped to the map); `null` without a pointer. */
  function pick(): TilePointerEvent | null {
    if (!pointer) return null;
    const ground = camera.groundAt(pointer.x, pointer.y);
    if (!ground) return null;
    const { width, height } = session.state.world;
    const fx = Math.floor(ground.x);
    const fy = Math.floor(ground.y);
    const inside = fx >= 0 && fy >= 0 && fx < width && fy < height;
    const x = Math.min(width - 1, Math.max(0, fx));
    const y = Math.min(height - 1, Math.max(0, fy));
    return { x, y, inside, screenX: pointer.x, screenY: pointer.y, ...mods };
  }

  /** Re-evaluates hover and drag after the pointer or the camera moved. */
  function repick(moved: boolean): void {
    const hit = pick();
    const hovered = hit?.inside ? hit : null;
    if (!sameTile(hovered, hover)) {
      hover = hovered;
      emit('tileHover', hover);
    } else if (hovered) {
      hover = hovered;
    }
    if (dragTile && hit && (hit.x !== dragTile.x || hit.y !== dragTile.y)) {
      dragTile = hit;
      emit('tileDrag', hit);
    }
    if (moved && hit) emit('pointerMove', hit);
  }

  function localPoint(e: PointerEvent | WheelEvent): { x: number; y: number } {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function syncMods(e: { shiftKey: boolean; ctrlKey: boolean; altKey: boolean }): boolean {
    const changed = e.shiftKey !== mods.shift || e.ctrlKey !== mods.ctrl || e.altKey !== mods.alt;
    mods.shift = e.shiftKey;
    mods.ctrl = e.ctrlKey;
    mods.alt = e.altKey;
    return changed;
  }

  /** Handles presses and releases from the `buttons` mask (chorded buttons arrive as pointermove). */
  function syncButtons(e: PointerEvent): void {
    const pressed = e.buttons & ~buttons;
    const released = buttons & ~e.buttons;
    buttons = e.buttons;
    if (pressed && !canvas.hasPointerCapture(e.pointerId)) canvas.setPointerCapture(e.pointerId);
    if (pressed & 1) {
      const hit = pick();
      if (hit?.inside) {
        dragTile = hit;
        emit('tileDown', hit);
      }
    }
    if (pressed & (2 | 4) && !pan && pointer) {
      pan = { button: pressed & 2 ? 2 : 4, startX: pointer.x, startY: pointer.y, lastX: pointer.x, lastY: pointer.y, moved: false };
    }
    if (released & 1 && dragTile) {
      const hit = pick() ?? dragTile;
      dragTile = null;
      emit('tileUp', hit);
    }
    if (pan && released & pan.button) {
      const hit = pick();
      if (!pan.moved && pan.button === 2 && hit) emit('rightClick', hit);
      pan = null;
    }
  }

  function updatePan(): void {
    if (!pan || !pointer) return;
    if (!pan.moved && Math.hypot(pointer.x - pan.startX, pointer.y - pan.startY) > DRAG_THRESHOLD_PX) pan.moved = true;
    if (pan.moved) camera.pan(pointer.x - pan.lastX, pointer.y - pan.lastY);
    pan.lastX = pointer.x;
    pan.lastY = pointer.y;
  }

  function cancelDrag(): void {
    if (dragTile) {
      dragTile = null;
      emit('dragCancel', undefined);
    }
    pan = null;
    buttons = 0;
  }

  const onPointerDown = (e: PointerEvent): void => {
    if (e.button === 1) e.preventDefault(); // no autoscroll on MMB
    pointer = localPoint(e);
    syncMods(e);
    syncButtons(e);
  };
  const onPointerMove = (e: PointerEvent): void => {
    pointer = localPoint(e);
    syncMods(e);
    if (e.buttons !== buttons) syncButtons(e);
    updatePan();
    cameraVersion = camera.version;
    repick(true);
  };
  const onPointerUp = (e: PointerEvent): void => {
    pointer = localPoint(e);
    syncMods(e);
    syncButtons(e);
  };
  const onPointerLeave = (): void => {
    if (buttons !== 0) return; // captured drags keep tracking outside the canvas
    pointer = null;
    repick(false);
  };
  const onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    pointer = localPoint(e);
    zoomAnchor = pointer;
    const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    zoomPending += -e.deltaY * scale * WHEEL_ZOOM_PER_PX;
  };
  const onContextMenu = (e: Event): void => e.preventDefault();

  const builtinKeys: Record<string, () => void> = {
    Space: () => {
      if (session.speed === 0) session.setSpeed(resumeSpeed);
      else {
        resumeSpeed = session.speed;
        session.setSpeed(0);
      }
    },
    BracketLeft: () => session.setSpeed(stepSpeed(session.speed, -1)),
    BracketRight: () => session.setSpeed(stepSpeed(session.speed, 1)),
    KeyG: () => renderer.grid.toggle(),
    KeyO: () => renderer.overlays.cycle(),
    F3: () => renderer.perf.toggle(),
  };

  /**
   * A modifier went down or up under a still pointer: the drag (the road's bend) or the hover (a placement
   * tool's Shift replace preview, P2-D53) is re-sent with the new modifiers.
   */
  function modsChanged(): void {
    const hit = pick();
    if (!hit) return;
    if (dragTile) emit('tileDrag', (dragTile = hit));
    else if (hover && hit.inside) emit('tileHover', (hover = hit));
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (isFieldKey(e.target, e)) return;
    if (syncMods(e)) modsChanged();
    if (e.metaKey || e.ctrlKey || e.altKey) return; // browser shortcuts stay the browser's
    const code = keyCodeOf(e);
    if (code === null) return;
    if (code in PAN_KEYS) {
      held.add(code);
      e.preventDefault();
      return;
    }
    const action = builtinKeys[code] ?? keyBindings.get(code);
    if (!action) return;
    e.preventDefault();
    if (!e.repeat) action(e);
  };
  const onKeyUp = (e: KeyboardEvent): void => {
    const code = keyCodeOf(e);
    if (code !== null) held.delete(code);
    if (syncMods(e)) modsChanged();
  };
  const onBlur = (): void => {
    held.clear();
    cancelDrag();
    // The key-ups of modifiers held while the window loses focus never come: a Shift replace preview
    // must not stay on (the next pointer event brings the real state).
    if (syncMods({ shiftKey: false, ctrlKey: false, altKey: false })) modsChanged();
  };

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', cancelDrag);
  canvas.addEventListener('pointerleave', onPointerLeave);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', onContextMenu);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);

  // Default hover highlight: the tile under the cursor (tools may draw their own on top).
  const offHover = on('tileHover', (t) => (t ? renderer.hover.show({ x: t.x, y: t.y, w: 1, h: 1 }) : renderer.hover.hide()));

  const offFrame = renderer.onBeforeFrame((dt) => {
    let dx = 0;
    let dy = 0;
    for (const code of held) {
      const dir = PAN_KEYS[code];
      if (dir) {
        dx += dir[0];
        dy += dir[1];
      }
    }
    const len = Math.hypot(dx, dy);
    if (len > 0) {
      const step = (KEY_PAN_SPEED * dt) / 1000 / len;
      camera.pan(-dx * step, -dy * step);
    }
    if (zoomPending !== 0) {
      const anchor = pointer ?? zoomAnchor;
      const part = zoomPending * (1 - Math.exp(-dt / WHEEL_SMOOTH_MS));
      const settled = Math.abs(zoomPending - part) < 1e-3;
      const want = settled ? zoomPending : part;
      const applied = camera.zoomAt(anchor.x, anchor.y, Math.exp(want));
      zoomPending = applied === 1 || settled ? 0 : zoomPending - want;
    }
    if (camera.version !== cameraVersion) {
      cameraVersion = camera.version;
      repick(false);
    }
  });

  return {
    on,
    bindKey(code, handler) {
      if (code in builtinKeys || code in PAN_KEYS) throw new Error(`Key ${code} is reserved by the camera and game controls`);
      keyBindings.set(code, handler);
      return () => {
        if (keyBindings.get(code) === handler) keyBindings.delete(code);
      };
    },
    get hover() {
      return hover;
    },
    get dragging() {
      return dragTile !== null;
    },
    dispose() {
      offHover();
      offFrame();
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', cancelDrag);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      clear();
      keyBindings.clear();
    },
  };
}

function sameTile(a: TilePointerEvent | null, b: TilePointerEvent | null): boolean {
  return a === b || (a !== null && b !== null && a.x === b.x && a.y === b.y);
}
