import { describe, expect, it } from 'vitest';
import { versionLabel } from './version.ts';

describe('versionLabel', () => {
  it('marks dev builds', () => {
    expect(versionLabel('0.1.0', true)).toBe('City Builder v0.1.0 (dev)');
  });

  it('shows the bare version in production', () => {
    expect(versionLabel('1.2.3', false)).toBe('City Builder v1.2.3');
  });
});
