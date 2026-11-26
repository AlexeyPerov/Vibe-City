import { describe, expect, it } from 'vitest';
import { focusBack, panelKeepsKey, panelKeyRoute, togglePanel } from './side-panel.ts';

describe('togglePanel', () => {
  it('opens a closed panel, swaps the other one for it, closes it when it is open', () => {
    expect(togglePanel(null, 'budget')).toBe('budget');
    expect(togglePanel('services', 'budget')).toBe('budget');
    expect(togglePanel('budget', 'services')).toBe('services');
    expect(togglePanel('budget', 'budget')).toBeNull();
    expect(togglePanel('services', 'services')).toBeNull();
  });
});

describe('panelKeyRoute', () => {
  const key = { key: 'Escape', modal: false, inside: false, typing: false, stray: false, owns: false };

  it('closes on Esc from the map, the HUD and inside the panel', () => {
    expect(panelKeyRoute(key)).toBe('close');
    expect(panelKeyRoute({ ...key, inside: true, owns: true })).toBe('close');
    // A field inside the panel (a slider is a form field too) closes it as well; so does a stray Esc.
    expect(panelKeyRoute({ ...key, inside: true, typing: true })).toBe('close');
    expect(panelKeyRoute({ ...key, stray: true, owns: true })).toBe('close');
  });

  it('leaves every key to a modal dialog over it, and Esc to a field outside it', () => {
    expect(panelKeyRoute({ ...key, modal: true })).toBe('pass');
    expect(panelKeyRoute({ ...key, modal: true, inside: true })).toBe('pass');
    expect(panelKeyRoute({ ...key, key: 'x', modal: true, stray: true, owns: true })).toBe('pass');
    expect(panelKeyRoute({ ...key, typing: true })).toBe('pass'); // the city name's rename
  });

  it('keeps a key whose focus fell out of the panel onto the page', () => {
    expect(panelKeyRoute({ ...key, key: 'x', stray: true, owns: true })).toBe('keep');
    expect(panelKeyRoute({ ...key, key: ' ', stray: true, owns: true })).toBe('keep');
  });

  it('passes on the keys of the map and of the controls in the panel', () => {
    // A click on the map (the canvas has the focus) or on an empty spot of the HUD: the game's keys.
    expect(panelKeyRoute({ ...key, key: 'x' })).toBe('pass');
    expect(panelKeyRoute({ ...key, key: 'x', stray: true, owns: false })).toBe('pass');
    // Inside: the slider or tab gets it, the panel stops it on the way out.
    expect(panelKeyRoute({ ...key, key: 'ArrowLeft', inside: true, owns: true })).toBe('pass');
    expect(panelKeyRoute({ ...key, key: 'Esc' })).toBe('pass');
  });
});

describe('panelKeepsKey: a focused slider keeps only its own keys (P3-D31)', () => {
  const el = (tagName: string, extra: Record<string, unknown> = {}) => ({ tagName, ...extra }) as unknown as EventTarget;
  const k = (key: string) => ({ key });

  it('a funding slider keeps its arrows; Space, Esc, the tool keys, ? and Ctrl+Z go on to the game', () => {
    const slider = el('INPUT', { type: 'range' });
    for (const key of ['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']) expect(panelKeepsKey(slider, k(key)), key).toBe(true);
    for (const key of [' ', 'Escape', 'x', '1', '?', 'z', '[']) expect(panelKeepsKey(slider, k(key)), key).toBe(false);
  });

  it('a check box keeps Space and Enter only', () => {
    expect(panelKeepsKey(el('INPUT', { type: 'checkbox' }), k(' '))).toBe(true);
    expect(panelKeepsKey(el('INPUT', { type: 'checkbox' }), k('x'))).toBe(false);
  });

  it('a text field, a button, a tab and the panel itself keep every key, as before (P2-D54)', () => {
    for (const target of [el('INPUT', { type: 'text' }), el('BUTTON'), el('DIV')]) {
      for (const key of [' ', 'x', 'ArrowLeft', 'Enter']) expect(panelKeepsKey(target, k(key)), key).toBe(true);
    }
  });
});

describe('focusBack', () => {
  const el = (name: string, isConnected = true) => ({ name, isConnected });
  const body = el('body');
  const button = el('budget button');
  const slider = el('slider in the panel');
  const nameField = el('city name field');
  const inPanel = (e: { name: string }) => e === slider;

  it('gives the focus back to the opener when it is in the panel or lost to the body', () => {
    expect(focusBack(button, slider, body, inPanel)).toBe(button);
    expect(focusBack(button, body, body, inPanel)).toBe(button);
    expect(focusBack(button, null, body, inPanel)).toBe(button);
  });

  it('leaves the focus where the player put it since', () => {
    expect(focusBack(button, nameField, body, inPanel)).toBeNull();
  });

  it('has nothing to give back to: the body, a removed element, an element of the panel itself', () => {
    expect(focusBack(null, slider, body, inPanel)).toBeNull();
    expect(focusBack(body, slider, body, inPanel)).toBeNull();
    expect(focusBack(el('gone', false), slider, body, inPanel)).toBeNull();
    expect(focusBack(slider, slider, body, inPanel)).toBeNull();
  });
});
