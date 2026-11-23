/** Retention is limited to disposable outputs. specs/, assets, fixtures and saves are never candidates. */
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { assertSafePath, within } from './qa-lease.ts';

export const OUTPUT_ROOTS = ['test-results', 'playwright-report', '.playwright-mcp'] as const;
export interface OutputNode { path: string; bytes: number; latest: number; children: OutputNode[] }
export interface Outputs { roots: OutputNode[]; pins: Map<string, string> }

export function inspectOutputs(root: string): Outputs {
  const pins = new Map<string, string>();
  const bases = OUTPUT_ROOTS.map((name) => resolve(root, name));
  const infrastructure = resolve(root, 'test-results/.qa');
  let uncertain = false;
  const scan = (path: string): OutputNode => {
    const node: OutputNode = { path, bytes: 0, latest: 0, children: [] };
    if (path === infrastructure) { pins.set(path, 'QA lease infrastructure'); return node; }
    try {
      const stat = lstatSync(path);
      node.latest = stat.mtimeMs;
      if (stat.isSymbolicLink()) { pins.set(path, 'symlink; never follow'); return node; }
      if (!stat.isDirectory()) { node.bytes = stat.size; return node; }
      const names = readdirSync(path);
      if (names.includes('.git')) { pins.set(path, 'project copy: review changes explicitly'); return node; }
      if (names.includes('.qa-lease.json')) pins.set(path, 'QA lease: inspect explicitly');
      if (names.includes('.qa-keep.json')) {
        pins.set(path, 'retained diagnostics');
        try {
          const marker = resolve(path, '.qa-keep.json');
          assertSafePath(root, marker);
          const value = JSON.parse(readFileSync(marker, 'utf8')) as { reason: string; owner: string; removeWhen: string; dependencies?: string[] };
          for (const key of ['reason', 'owner', 'removeWhen'] as const)
            if (typeof value?.[key] !== 'string' || !value[key].trim()) throw Error(`Missing ${key}`);
          if (value.dependencies !== undefined && !Array.isArray(value.dependencies)) throw Error('Invalid dependencies');
          for (const name of value.dependencies ?? []) {
            if (typeof name !== 'string' || isAbsolute(name) || name.split(/[\\/]/).includes('..')) throw Error('Unsafe dependency');
            const dep = resolve(root, name);
            if (!bases.some((base) => within(dep, base))) throw Error('Dependency outside disposable outputs');
            // Preserve symlinked dependencies as paths without reading their targets.
            pins.set(dep, `dependency of ${marker}`);
          }
        } catch { uncertain = true; pins.set(path, 'unreadable retention marker'); }
      }
      for (const name of names) {
        const child = scan(resolve(path, name));
        node.children.push(child);
        node.bytes += child.bytes;
        node.latest = Math.max(node.latest, child.latest);
      }
    } catch { pins.set(path, 'unreadable output'); uncertain = true; }
    return node;
  };
  const roots: OutputNode[] = [];
  for (const base of bases) {
    if (!lstatSync(base, { throwIfNoEntry: false })) continue;
    assertSafePath(root, base);
    roots.push(scan(base));
  }
  // A malformed receipt can hide dependencies, so fail closed until it is repaired.
  if (uncertain) for (const base of bases) pins.set(base, 'unknown retention dependencies');
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0');
  for (const name of tracked) {
    const path = resolve(root, name);
    if (name && bases.some((base) => within(path, base))) pins.set(path, 'tracked input');
  }
  return { roots, pins };
}

export function cleanupCandidates(outputs: Outputs, now = Date.now(), scope?: string, completed = false): OutputNode[] {
  const result: OutputNode[] = [];
  const pins = [...outputs.pins.keys()];
  const visit = (node: OutputNode): void => {
    if (scope && !within(node.path, scope) && !within(scope, node.path)) return;
    if (pins.some((pin) => within(node.path, pin))) return;
    if ((!scope || within(node.path, scope)) && !pins.some((pin) => within(pin, node.path)) && (completed || node.latest < now - 48 * 60 * 60 * 1000)) { result.push(node); return; }
    for (const child of node.children) visit(child);
  };
  // Keep the containers; clean only eligible descendants.
  for (const root of outputs.roots) for (const node of root.children) visit(node);
  return result;
}

export function assertWritableOutputs(root: string, names: readonly string[]): void {
  if (names.length === 0) return;
  const { pins } = inspectOutputs(root);
  for (const name of names) {
    const path = resolve(root, name);
    assertSafePath(root, path);
    for (const [pin, reason] of pins)
      if (within(pin, path) || within(path, pin)) throw Error(`Protected QA output: ${name} (${reason}). Move selected diagnostics and update dependencies before retrying.`);
  }
}
