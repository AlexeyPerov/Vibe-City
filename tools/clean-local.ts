/** Preview is read-only. Apply holds the same checkout-wide QA lease as the runners. */
import { existsSync, rmSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { acquireQaLease, assertQaIdle, assertSafePath, leasePath, repositoryRoot, within } from './qa-lease.ts';
import { OUTPUT_ROOTS, cleanupCandidates, inspectOutputs } from './qa-files.ts';

export function cleanLocal(args: string[], root = repositoryRoot): number {
  let release: (() => void) | undefined;
  try {
    const { values } = parseArgs({ args, options: { apply: { type: 'boolean', default: false }, 'recover-stale': { type: 'boolean', default: false }, path: { type: 'string' }, completed: { type: 'boolean', default: false } } });
    const scope = values.path ? resolve(root, values.path) : undefined;
    if (values.completed && !scope) throw Error('--completed requires an explicit --path owned by the completed task');
    if (scope) {
      assertSafePath(root, scope);
      if (!OUTPUT_ROOTS.some((name) => scope !== resolve(root, name) && within(scope, resolve(root, name)))) throw Error('--path must be a descendant of a disposable output root');
    }
    if (values['recover-stale'] && !values.apply) throw Error('--recover-stale requires --apply');
    if (values.apply) release = acquireQaLease(root, 'clean:local', values['recover-stale']);
    else if (existsSync(leasePath(root))) throw Error('QA busy: preview deferred while the lease is held');
    assertQaIdle(root);
    const outputs = inspectOutputs(root);
    const candidates = cleanupCandidates(outputs, Date.now(), scope, values.completed);
    const summary = {
      apply: values.apply,
      remove: candidates.map((node) => relative(root, node.path)),
      bytes: candidates.reduce((n, node) => n + node.bytes, 0),
      retained: Object.fromEntries([...outputs.pins].map(([path, why]) => [relative(root, path), why])),
    };
    if (values.apply) {
      // Re-read protection immediately before mutation; cooperating writers hold the same lease.
      const fresh = inspectOutputs(root);
      const eligible = new Map(cleanupCandidates(fresh, Date.now(), scope, values.completed).map((node) => [node.path, node]));
      assertQaIdle(root);
      for (const node of candidates) {
        assertSafePath(root, node.path);
        if (eligible.get(node.path)?.latest !== node.latest || eligible.get(node.path)?.bytes !== node.bytes) throw Error(`Output changed: ${node.path}`);
        if ([...fresh.pins.keys()].some((pin) => within(node.path, pin) || within(pin, node.path))) throw Error(`Protection changed: ${node.path}`);
      }
      for (const node of candidates) {
        assertSafePath(root, node.path);
        rmSync(node.path, { recursive: true });
      }
    }
    console.log(JSON.stringify(summary, null, 2));
    return 0;
  } catch (error) {
    console.error(String(error));
    return 1;
  } finally { release?.(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  process.exitCode = cleanLocal(process.argv.slice(2));
