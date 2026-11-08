// Architecture guard: src/core and src/procgen are plain deterministic TypeScript.
// No DOM, Babylon, Svelte or other app layers; no wall clock or ambient randomness (D-12, D-15, D-18).

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('..', import.meta.url));

/** Each guarded layer and the source folders it may import from. */
const LAYERS = [
  { dir: 'core', mayImport: ['core'] },
  { dir: 'procgen', mayImport: ['procgen', 'core'] },
] as const;

const FORBIDDEN = [
  { pattern: /\bMath\.random\b/, reason: 'Math.random: use the simulation RNG (core/rng.ts)' },
  { pattern: /\bDate\.now\b|\bnew Date\b/, reason: 'wall clock: time comes from state.tick' },
  { pattern: /\bperformance\.now\b/, reason: 'performance.now: no timing inside the core' },
  { pattern: /\bcrypto\./, reason: 'crypto: ambient randomness' },
  { pattern: /(?<![.\w$])(window|document|navigator|globalThis)\b/, reason: 'DOM/global access' },
  { pattern: /\b(localStorage|sessionStorage|indexedDB|requestAnimationFrame)\b/, reason: 'browser API' },
];

function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

function stripStrings(code: string): string {
  return code.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, '""');
}

const IMPORT_RE = /\b(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(?\s*['"]([^'"]+)['"]/g;

/** Violations in one source file of a layer that may import only from `mayImport` folders. */
function findViolations(source: string, file: string, mayImport: readonly string[]): string[] {
  const code = stripComments(source);
  const problems: string[] = [];
  for (const match of code.matchAll(IMPORT_RE)) {
    const spec = match[1] ?? match[2] ?? '';
    if (!spec.startsWith('.')) {
      problems.push(`imports package "${spec}"`);
      continue;
    }
    const target = relative(SRC, resolve(dirname(file), spec));
    const root = target.split(sep)[0] ?? '';
    if (target.startsWith('..') || !mayImport.includes(root)) problems.push(`imports "${spec}" (src/${target})`);
  }
  const bare = stripStrings(code);
  for (const { pattern, reason } of FORBIDDEN) {
    if (pattern.test(bare)) problems.push(reason);
  }
  return problems;
}

function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts'))
    .map((name) => join(dir, name))
    .sort();
}

describe('architecture', () => {
  for (const layer of LAYERS) {
    it(`src/${layer.dir} stays pure`, () => {
      const files = sourceFiles(join(SRC, layer.dir));
      if (layer.dir === 'core') expect(files.length).toBeGreaterThan(5);
      const report = files.flatMap((file) =>
        findViolations(readFileSync(file, 'utf8'), file, layer.mayImport).map(
          (problem) => `${relative(SRC, file)}: ${problem}`,
        ),
      );
      expect(report).toEqual([]);
    });
  }

  it('detects forbidden imports and globals (self-test)', () => {
    const file = join(SRC, 'core', 'sim', 'example.ts');
    const bad = [
      "import { Scene } from '@babylonjs/core/scene';",
      "import { mount } from 'svelte';",
      "import { readFileSync } from 'node:fs';",
      "import type { GameSession } from '../../game/session.ts';",
      "export { x } from '../../render/renderer.ts';",
      'const r = Math.random();',
      'const t = Date.now() + performance.now();',
      'window.foo = document.body;',
    ].join('\n');
    expect(findViolations(bad, file, ['core'])).toEqual([
      'imports package "@babylonjs/core/scene"',
      'imports package "svelte"',
      'imports package "node:fs"',
      'imports "../../game/session.ts" (src/game/session.ts)',
      'imports "../../render/renderer.ts" (src/render/renderer.ts)',
      'Math.random: use the simulation RNG (core/rng.ts)',
      'wall clock: time comes from state.tick',
      'performance.now: no timing inside the core',
      'DOM/global access',
    ]);

    const good = [
      "import { seedRng } from '../rng.ts';",
      "import type { World } from '../world/world.ts';",
      '// Math.random in a comment is fine',
      "const label = 'window';",
      'const pane = building.window;',
      'const windowGrid = 1;',
    ].join('\n');
    expect(findViolations(good, file, ['core'])).toEqual([]);
  });
});
