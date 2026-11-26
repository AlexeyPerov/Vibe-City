import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Renderer } from '../render/renderer.ts';
import { createInput, isFieldKey, isQuickSaveShortcut, isTextField, isTypingTarget, isUndoShortcut, keyCodeOf, stepSpeed, type TilePointerEvent } from './input.ts';
import type { GameSession } from './session.ts';
import { DENSITY_DOWN_CODES, DENSITY_UP_CODES, ESCAPE_CODE, TOOL_DEFS, TOOL_FAMILIES } from './tools/registry.ts';

/** A keyboard event as a test (or an automation tool) builds it. */
const key = (key: string, code = '', location = 0) => ({ key, code, location });

describe('input helpers', () => {
  it('steps the speed with [ and ] without pausing', () => {
    expect(stepSpeed(1, 1)).toBe(2);
    expect(stepSpeed(3, 1)).toBe(3);
    expect(stepSpeed(0, 1)).toBe(1);
    expect(stepSpeed(3, -1)).toBe(2);
    expect(stepSpeed(1, -1)).toBe(1);
    expect(stepSpeed(0, -1)).toBe(0);
  });

  it('leaves keys typed into form fields alone', () => {
    expect(isTypingTarget({ tagName: 'INPUT' } as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget({ tagName: 'textarea' } as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget({ tagName: 'CANVAS', isContentEditable: false } as unknown as EventTarget)).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});

describe('keyCodeOf: the code first, the key when an event has no code (playtest observation 1)', () => {
  it('a real keyboard: the code, whatever the layout puts on the key', () => {
    expect(keyCodeOf(key('ß', 'Minus'))).toBe('Minus'); // German layout
    expect(keyCodeOf(key('´', 'Equal'))).toBe('Equal');
    expect(keyCodeOf(key('-', 'Slash'))).toBe('Slash'); // German "-" is not the density key: the code wins
    expect(keyCodeOf(key('й', 'KeyQ'))).toBe('KeyQ'); // Russian layout
    expect(keyCodeOf(key('+', 'NumpadAdd', 3))).toBe('NumpadAdd');
  });

  it('no code: - and = (and +, _) by their key, the keypad by its location', () => {
    for (const code of ['', 'Unidentified']) {
      expect(keyCodeOf(key('-', code))).toBe('Minus');
      expect(keyCodeOf(key('_', code))).toBe('Minus');
      expect(keyCodeOf(key('=', code))).toBe('Equal');
      expect(keyCodeOf(key('+', code))).toBe('Equal');
      expect(keyCodeOf(key('-', code, 3))).toBe('NumpadSubtract');
      expect(keyCodeOf(key('+', code, 3))).toBe('NumpadAdd');
    }
    for (const k of ['-', '_']) expect(DENSITY_DOWN_CODES).toContain(keyCodeOf(key(k)));
    for (const k of ['=', '+']) expect(DENSITY_UP_CODES).toContain(keyCodeOf(key(k)));
    expect(DENSITY_DOWN_CODES).toContain(keyCodeOf(key('-', '', 3)));
    expect(DENSITY_UP_CODES).toContain(keyCodeOf(key('+', '', 3)));
  });

  it('no code: the other hotkeys too — letters, digits, Space, [ ], arrows, Esc, F-keys', () => {
    expect(keyCodeOf(key('q'))).toBe('KeyQ');
    expect(keyCodeOf(key('Q'))).toBe('KeyQ');
    expect(keyCodeOf(key('5'))).toBe('Digit5');
    expect(keyCodeOf(key('5', '', 3))).toBe('Numpad5');
    expect(keyCodeOf(key(' '))).toBe('Space');
    expect(keyCodeOf(key('['))).toBe('BracketLeft');
    expect(keyCodeOf(key(']'))).toBe('BracketRight');
    expect(keyCodeOf(key('ArrowUp'))).toBe('ArrowUp');
    expect(keyCodeOf(key('Left'))).toBe('ArrowLeft');
    expect(keyCodeOf(key('Escape'))).toBe(ESCAPE_CODE);
    expect(keyCodeOf(key('F3'))).toBe('F3');
    for (const k of ['', 'Shift', 'Enter', 'Tab', 'ü', '/', 'F13', 'Dead']) expect(keyCodeOf(key(k)), k).toBeNull();
  });

  it('no key of a US keyboard reaches the density codes but - _ = +, and none of those reaches another binding', () => {
    const printable = [...'abcdefghijklmnopqrstuvwxyz0123456789`~!@#$%^&*()-_=+[]{}\\|;:\'",.<>/? '];
    const density = new Set([...DENSITY_DOWN_CODES, ...DENSITY_UP_CODES]);
    const others = new Set([
      ...TOOL_DEFS.flatMap((d) => d.codes),
      ...TOOL_FAMILIES.flatMap((f) => f.codes),
      ESCAPE_CODE,
      // input.ts: camera and game keys
      ...['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'BracketLeft', 'BracketRight', 'KeyG', 'KeyO'],
    ]);
    for (const k of printable) {
      const code = keyCodeOf(key(k));
      const isDensityKey = '-_=+'.includes(k);
      expect(code !== null && density.has(code), k).toBe(isDensityKey);
      if (isDensityKey) expect(others.has(code!), k).toBe(false);
    }
  });
});

describe('isUndoShortcut: Ctrl+Z / ⌘Z (P2-D52)', () => {
  const press = (k: string, code: string, mods: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey', boolean>>) => ({
    key: k,
    code,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...mods,
  });

  it('Ctrl+Z and ⌘Z, by the letter the layout types; also without a code (automation tools)', () => {
    expect(isUndoShortcut(press('z', 'KeyZ', { ctrlKey: true }))).toBe(true);
    expect(isUndoShortcut(press('z', 'KeyZ', { metaKey: true }))).toBe(true);
    expect(isUndoShortcut(press('z', '', { metaKey: true }))).toBe(true);
    expect(isUndoShortcut(press('Z', 'KeyZ', { ctrlKey: true }))).toBe(true); // Caps Lock
    // AZERTY: the Z is where QWERTY has W; the key under Z types w.
    expect(isUndoShortcut(press('z', 'KeyW', { ctrlKey: true }))).toBe(true);
    expect(isUndoShortcut(press('w', 'KeyZ', { ctrlKey: true }))).toBe(false);
    // A layout without Latin letters: the physical key.
    expect(isUndoShortcut(press('я', 'KeyZ', { ctrlKey: true }))).toBe(true);
  });

  it('not without Ctrl/⌘, not with Shift (redo elsewhere) or Alt, not another letter', () => {
    expect(isUndoShortcut(press('z', 'KeyZ', {}))).toBe(false);
    expect(isUndoShortcut(press('Z', 'KeyZ', { ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(isUndoShortcut(press('z', 'KeyZ', { ctrlKey: true, altKey: true }))).toBe(false);
    expect(isUndoShortcut(press('y', 'KeyY', { ctrlKey: true }))).toBe(false);
  });
});

describe('isQuickSaveShortcut: Ctrl+S / ⌘S (P2-D62)', () => {
  const press = (k: string, code: string, mods: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey', boolean>>) => ({
    key: k,
    code,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...mods,
  });

  it('Ctrl+S and ⌘S by the letter the layout types, also without a code; the physical key without Latin letters', () => {
    expect(isQuickSaveShortcut(press('s', 'KeyS', { ctrlKey: true }))).toBe(true);
    expect(isQuickSaveShortcut(press('s', 'KeyS', { metaKey: true }))).toBe(true);
    expect(isQuickSaveShortcut(press('s', '', { ctrlKey: true }))).toBe(true); // the app's built-in browser
    expect(isQuickSaveShortcut(press('S', 'KeyS', { metaKey: true }))).toBe(true); // Caps Lock
    expect(isQuickSaveShortcut(press('ы', 'KeyS', { ctrlKey: true }))).toBe(true);
    // Dvorak: the S is where QWERTY has ;, the key under S types o.
    expect(isQuickSaveShortcut(press('s', 'Semicolon', { ctrlKey: true }))).toBe(true);
    expect(isQuickSaveShortcut(press('o', 'KeyS', { ctrlKey: true }))).toBe(false);
  });

  it('not S alone (pan down), not with Shift or Alt, not Ctrl+Z', () => {
    expect(isQuickSaveShortcut(press('s', 'KeyS', {}))).toBe(false);
    expect(isQuickSaveShortcut(press('S', 'KeyS', { ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(isQuickSaveShortcut(press('s', 'KeyS', { metaKey: true, altKey: true }))).toBe(false);
    expect(isQuickSaveShortcut(press('z', 'KeyZ', { ctrlKey: true }))).toBe(false);
    expect(isUndoShortcut(press('s', 'KeyS', { ctrlKey: true }))).toBe(false);
  });

  it('text fields keep their keys; a slider, check box or button with the focus does not', () => {
    const el = (tagName: string, extra: Record<string, unknown> = {}) => ({ tagName, ...extra }) as unknown as EventTarget;
    for (const type of ['text', 'search', 'number', '', 'TEXT']) expect(isTextField(el('INPUT', { type })), type).toBe(true);
    expect(isTextField(el('textarea'))).toBe(true);
    expect(isTextField(el('DIV', { isContentEditable: true }))).toBe(true);
    for (const type of ['range', 'checkbox', 'radio', 'button', 'file']) expect(isTextField(el('INPUT', { type })), type).toBe(false);
    expect(isTextField(el('BUTTON'))).toBe(false);
    expect(isTextField(el('SELECT'))).toBe(false);
    expect(isTextField(el('CANVAS'))).toBe(false);
    expect(isTextField(null)).toBe(false);
  });
});

describe('isFieldKey: what a focused field keeps from the game (P3-18 playtest observation 1)', () => {
  const el = (tagName: string, extra: Record<string, unknown> = {}) => ({ tagName, ...extra }) as unknown as EventTarget;
  const k = (key: string) => ({ key });

  it('a text field, a text area, a select and editable content keep every key', () => {
    for (const target of [el('INPUT', { type: 'text' }), el('INPUT'), el('TEXTAREA'), el('SELECT'), el('DIV', { isContentEditable: true })]) {
      for (const key of [' ', 'Escape', 'r', 'ArrowLeft', 'z']) expect(isFieldKey(target, k(key)), key).toBe(true);
    }
  });

  it('a focused slider keeps only the keys that move it: Space, Esc, letters and Ctrl+Z reach the game', () => {
    const slider = el('INPUT', { type: 'range' });
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']) {
      expect(isFieldKey(slider, k(key)), key).toBe(true);
    }
    for (const key of [' ', 'Escape', 'q', '1', '[', 'z', '?', 'F1']) expect(isFieldKey(slider, k(key)), key).toBe(false);
  });

  it('a check box or input button keeps Space and Enter; a radio button also the arrows', () => {
    for (const type of ['checkbox', 'button', 'submit']) {
      const target = el('INPUT', { type });
      expect(isFieldKey(target, k(' '))).toBe(true);
      expect(isFieldKey(target, k('Enter'))).toBe(true);
      expect(isFieldKey(target, k('Escape'))).toBe(false);
      expect(isFieldKey(target, k('r'))).toBe(false);
    }
    expect(isFieldKey(el('INPUT', { type: 'radio' }), k('ArrowDown'))).toBe(true);
  });

  it('the canvas, a button element, the page and no target keep nothing', () => {
    for (const target of [el('CANVAS'), el('BUTTON'), el('BODY'), null]) expect(isFieldKey(target, k(' '))).toBe(false);
  });
});

describe('createInput: a modifier under a still pointer (P2-D53)', () => {
  /** An event of `type` with the given fields (Node has `Event`, not `PointerEvent` or `KeyboardEvent`). */
  function event(type: string, fields: Record<string, unknown>): Event {
    const e = new Event(type);
    for (const [k, v] of Object.entries(fields)) Object.defineProperty(e, k, { value: v });
    return e;
  }

  function setup() {
    const win = new EventTarget();
    vi.stubGlobal('window', win);
    const canvas = Object.assign(new EventTarget(), {
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
      hasPointerCapture: () => true,
      setPointerCapture: () => {},
    });
    const renderer = {
      camera: { version: 0, groundAt: (x: number, y: number) => ({ x: x / 10, y: y / 10 }), pan: () => {}, zoomAt: () => 1 },
      grid: { toggle: () => {} },
      overlays: { cycle: () => {} },
      perf: { toggle: () => {} },
      hover: { show: () => {}, hide: () => {} },
      onBeforeFrame: () => () => {},
    };
    const session = {
      speed: 0,
      setSpeed(speed: number) {
        session.speed = speed;
      },
      state: { world: { width: 32, height: 32 } },
    };
    const input = createInput(canvas as unknown as HTMLCanvasElement, session as unknown as GameSession, renderer as unknown as Renderer);
    const hovers: TilePointerEvent[] = [];
    input.on('tileHover', (e) => {
      if (e) hovers.push(e);
    });
    const mods = (shiftKey: boolean) => ({ shiftKey, ctrlKey: false, altKey: false, metaKey: false });
    canvas.dispatchEvent(event('pointermove', { clientX: 55, clientY: 72, buttons: 0, ...mods(false) }));
    return { win, input, hovers, mods, session };
  }

  afterEach(() => vi.unstubAllGlobals());

  it('Shift down and up re-send the hover with the modifier; leaving the window drops it', () => {
    const { win, input, hovers, mods } = setup();
    expect(hovers).toHaveLength(1);
    expect(hovers[0]).toMatchObject({ x: 5, y: 7, shift: false });
    win.dispatchEvent(event('keydown', { key: 'Shift', code: 'ShiftLeft', location: 1, repeat: false, target: null, ...mods(true) }));
    expect(hovers).toHaveLength(2);
    expect(hovers[1]).toMatchObject({ x: 5, y: 7, shift: true });
    expect(input.hover).toMatchObject({ shift: true });
    // A repeat with the same modifiers changes nothing.
    win.dispatchEvent(event('keydown', { key: 'Shift', code: 'ShiftLeft', location: 1, repeat: true, target: null, ...mods(true) }));
    expect(hovers).toHaveLength(2);
    win.dispatchEvent(event('keyup', { key: 'Shift', code: 'ShiftLeft', location: 1, ...mods(false) }));
    expect(hovers.at(-1)).toMatchObject({ shift: false });
    win.dispatchEvent(event('keydown', { key: 'Shift', code: 'ShiftLeft', location: 1, repeat: false, target: null, ...mods(true) }));
    win.dispatchEvent(new Event('blur'));
    expect(hovers.at(-1)).toMatchObject({ x: 5, y: 7, shift: false });
    input.dispose();
  });

  it('Space pauses and resumes with a funding slider in focus; the arrows stay with the slider (P3-18 observation 1)', () => {
    const { win, input, mods, session } = setup();
    const slider = { tagName: 'INPUT', type: 'range' };
    let pressed = 0;
    input.bindKey('KeyR', () => (pressed += 1));
    win.dispatchEvent(event('keydown', { key: ' ', code: 'Space', location: 0, repeat: false, target: slider, ...mods(false) }));
    expect(session.speed).toBe(1);
    win.dispatchEvent(event('keydown', { key: ' ', code: 'Space', location: 0, repeat: false, target: slider, ...mods(false) }));
    expect(session.speed).toBe(0);
    win.dispatchEvent(event('keydown', { key: 'r', code: 'KeyR', location: 0, repeat: false, target: slider, ...mods(false) }));
    expect(pressed).toBe(1);
    // In a text field the same keys are the field's.
    const text = { tagName: 'INPUT', type: 'text' };
    win.dispatchEvent(event('keydown', { key: ' ', code: 'Space', location: 0, repeat: false, target: text, ...mods(false) }));
    win.dispatchEvent(event('keydown', { key: 'r', code: 'KeyR', location: 0, repeat: false, target: text, ...mods(false) }));
    expect(session.speed).toBe(0);
    expect(pressed).toBe(1);
    input.dispose();
  });
});
