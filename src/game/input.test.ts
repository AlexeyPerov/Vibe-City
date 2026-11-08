import { describe, expect, it } from 'vitest';
import { isTypingTarget, stepSpeed } from './input.ts';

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
