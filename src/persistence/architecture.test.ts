// ARCHITECTURE §1: src/persistence depends only on src/core (storage adapters may use browser APIs,
// but never the game, the renderer or the UI). The session-aware part lives in src/game/saves.ts.

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('..', import.meta.url));
const DIR = join(SRC, 'persistence');
const IMPORT_RE = /\b(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]/g;

describe('src/persistence architecture', () => {
  it('imports only src/core and itself, no packages', () => {
    const files = readdirSync(DIR).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'test-cities.ts');
    expect(files.length).toBeGreaterThan(8);
    const problems: string[] = [];
    for (const file of files) {
      const code = readFileSync(join(DIR, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      for (const match of code.matchAll(IMPORT_RE)) {
        const spec = match[1] ?? match[2] ?? '';
        const root = spec.startsWith('.') ? relative(SRC, resolve(dirname(join(DIR, file)), spec)).split(sep)[0] : `package ${spec}`;
        if (root !== 'core' && root !== 'persistence') problems.push(`${file}: ${spec}`);
      }
    }
    expect(problems).toEqual([]);
  });
});
