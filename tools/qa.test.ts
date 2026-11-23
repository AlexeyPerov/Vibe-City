import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acquireQaLease, leasePath } from './qa-lease.ts';
import { cleanupCandidates, inspectOutputs } from './qa-files.ts';
import { cleanLocal } from './clean-local.ts';
import { runQa } from './qa-run.ts';

let root: string;
const file = (name: string, value = 'data'): string => {
  const path = resolve(root, name); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, value); return path;
};
const keep = (name: string, dependencies: string[] = []): void => {
  file(`${name}/.qa-keep.json`, JSON.stringify({ reason: 'open issue', owner: 'test', removeWhen: 'fixed', dependencies }));
};
const old = (name: string): void => {
  const path = resolve(root, name), time = new Date(Date.now() - 3 * 86400000);
  if (existsSync(path)) {
    const walk = (p: string): void => {
      try { for (const n of readdirSync(p)) walk(resolve(p, n)); } catch { /* File. */ }
      utimesSync(p, time, time);
    };
    walk(path);
  }
};
beforeEach(() => {
  root = realpathSync(mkdtempSync(resolve(tmpdir(), 'city-qa-')));
  execFileSync('git', ['init', '-q', root]);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }); });

describe('checkout QA lease', () => {
  it('excludes another owner and releases only its own token', () => {
    const release = acquireQaLease(root, 'first');
    expect(() => acquireQaLease(root, 'second')).toThrow(/busy/);
    const owner = JSON.parse(readFileSync(leasePath(root), 'utf8'));
    writeFileSync(leasePath(root), JSON.stringify({ ...owner, token: 'changed' }));
    expect(release).toThrow(/another QA owner/);
    expect(existsSync(leasePath(root))).toBe(true);
  });
  it('requires explicit recovery of a provably stale local owner', () => {
    file('test-results/.qa/.qa-lease.json', JSON.stringify({ version: 1, token: 'dead', host: hostname(), pid: 999999999, started: 'old', label: 'crashed' }));
    expect(() => acquireQaLease(root, 'new')).toThrow(/confirmed stale/);
    acquireQaLease(root, 'new', true)();
    expect(existsSync(leasePath(root))).toBe(false);
  });
  it('does not recover a remote, corrupt, or live lease', () => {
    const release = acquireQaLease(root, 'live');
    expect(() => acquireQaLease(root, 'new', true)).toThrow(/active or uncertain/);
    release();
    file('test-results/.qa/.qa-lease.json', JSON.stringify({ version: 1, token: 'remote', host: 'remote.invalid', pid: 999999999, started: 'old', label: 'remote' }));
    expect(() => acquireQaLease(root, 'new', true)).toThrow(/uncertain/);
    file('test-results/.qa/.qa-lease.json', '{');
    expect(() => acquireQaLease(root, 'new', true)).toThrow();
  });
});

describe('selective cleanup', () => {
  it('previews without mutation; applies only to old unprotected siblings', () => {
    file('test-results/old/trace.txt'); old('test-results/old');
    file('test-results/current/trace.txt');
    keep('test-results/retained'); old('test-results/retained');
    expect(cleanLocal([], root)).toBe(0);
    expect(existsSync(resolve(root, 'test-results/old/trace.txt'))).toBe(true);
    expect(existsSync(leasePath(root))).toBe(false);
    expect(cleanLocal(['--apply'], root)).toBe(0);
    expect(existsSync(resolve(root, 'test-results/old'))).toBe(false);
    expect(existsSync(resolve(root, 'test-results/current/trace.txt'))).toBe(true);
    expect(existsSync(resolve(root, 'test-results/retained/.qa-keep.json'))).toBe(true);
    expect(existsSync(leasePath(root))).toBe(false);
  });
  it('allows fresh completed output only with an explicit scope and preserves neighboring work', () => {
    file('test-results/own/result.txt');
    file('test-results/neighbor/result.txt');
    expect(cleanLocal(['--completed', '--apply'], root)).toBe(1);
    expect(cleanLocal(['--path', 'specs', '--completed', '--apply'], root)).toBe(1);
    expect(cleanLocal(['--path', 'test-results/own', '--completed', '--apply'], root)).toBe(0);
    expect(existsSync(resolve(root, 'test-results/own'))).toBe(false);
    expect(existsSync(resolve(root, 'test-results/neighbor/result.txt'))).toBe(true);
  });
  it('preserves binary dependencies without parsing them and leaves other output eligible', () => {
    keep('test-results/selected', ['test-results/traces/trace.zip']);
    file('test-results/traces/trace.zip', '\u0000\ufffd'); old('test-results/traces');
    file('test-results/obsolete/log'); old('test-results/obsolete');
    const selected = cleanupCandidates(inspectOutputs(root)).map((n) => n.path);
    expect(selected).toEqual([resolve(root, 'test-results/obsolete')]);
  });
  it('fails closed on malformed markers and unsafe dependencies', () => {
    file('test-results/old/log'); old('test-results/old');
    for (const marker of ['{', JSON.stringify({ reason: 'issue', owner: 'test', removeWhen: 'fixed', dependencies: ['../outside'] })]) {
      file('test-results/retained/.qa-keep.json', marker);
      expect(cleanupCandidates(inspectOutputs(root))).toEqual([]);
    }
  });
  it('never selects specs, assets, fixtures, user saves, tracked outputs, symlinks, or project copies', () => {
    for (const name of ['specs/stage/notes.md', 'assets/source/art.png', 'fixtures/saves/city.json', 'saves/user.json']) { file(name); old(name); }
    file('test-results/tracked/log'); old('test-results/tracked');
    execFileSync('git', ['add', '-f', 'test-results/tracked/log'], { cwd: root });
    file('test-results/copy/.git', 'gitdir: /external/repo'); old('test-results/copy');
    symlinkSync(resolve(root, 'specs'), resolve(root, 'test-results/escape'));
    expect(cleanupCandidates(inspectOutputs(root))).toEqual([]);
    expect(cleanLocal(['--apply'], root)).toBe(0);
    expect(readFileSync(resolve(root, 'specs/stage/notes.md'), 'utf8')).toBe('data');
  });
  it('does not clean while a QA writer holds the lease', () => {
    file('test-results/old/log'); old('test-results/old');
    const release = acquireQaLease(root, 'capture');
    try {
      expect(cleanLocal([], root)).toBe(1);
      expect(cleanLocal(['--apply'], root)).toBe(1);
      expect(existsSync(resolve(root, 'test-results/old/log'))).toBe(true);
    } finally { release(); }
  });
});

describe('QA wrapper', () => {
  const tool = (body: string): void => { file('tools/perf.ts', `import fs from 'node:fs';\n${body}`); };
  it('forwards arguments and the real child failure, then releases the lease', async () => {
    tool("fs.writeFileSync('arguments.json', JSON.stringify(process.argv.slice(2))); process.exit(7);");
    expect(await runQa('perf', ['--quality', 'low'], root)).toBe(7);
    expect(JSON.parse(readFileSync(resolve(root, 'arguments.json'), 'utf8'))).toEqual(['--quality', 'low']);
    expect(existsSync(leasePath(root))).toBe(false);
    const reports = readdirSync(resolve(root, 'test-results/qa-runs'));
    expect(JSON.parse(readFileSync(resolve(root, 'test-results/qa-runs', reports[0]!), 'utf8')).status).toBe('FAIL');
  });
  it('blocks before spawning a child when another QA run owns the resource', async () => {
    tool("fs.writeFileSync('started', 'bad');");
    const release = acquireQaLease(root, 'other');
    try { expect(await runQa('perf', [], root)).toBe(1); }
    finally { release(); }
    expect(existsSync(resolve(root, 'started'))).toBe(false);
  });
  it('blocks overwriting retained fixed outputs and their explicit dependencies', async () => {
    tool("fs.writeFileSync('started', 'bad');");
    keep('test-results/selected', ['test-results/perf-dist']);
    expect(await runQa('perf', ['--build'], root)).toBe(1);
    expect(existsSync(resolve(root, 'started'))).toBe(false);
    expect(existsSync(leasePath(root))).toBe(false);
  });
  it('keeps an already-running direct QA process and blocks both writers and cleanup', async () => {
    tool("fs.writeFileSync('ready', '1'); setInterval(() => {}, 1000);");
    file('test-results/old/trace'); old('test-results/old');
    const child = spawn(process.execPath, [resolve(root, 'tools/perf.ts')], {cwd: root, stdio: 'ignore'});
    const closed = once(child, 'close');
    try {
      for (let i = 0; i < 100 && !existsSync(resolve(root, 'ready')); i++) await new Promise((done) => setTimeout(done, 10));
      expect(existsSync(resolve(root, 'ready'))).toBe(true);
      expect(await runQa('shots', [], root)).toBe(1);
      expect(cleanLocal(['--apply'], root)).toBe(1);
      expect(existsSync(resolve(root, 'test-results/old/trace'))).toBe(true);
      expect(child.exitCode).toBe(null);
    } finally { child.kill('SIGTERM'); await closed; }
    expect(existsSync(leasePath(root))).toBe(false);
  });
  it('runs E2E preflight under the lease and forwards native Playwright filters', async () => {
    file('tools/e2e-preflight.ts', "import fs from 'node:fs'; fs.writeFileSync('preflight-ran', '1');");
    file('node_modules/@playwright/test/cli.js', "require('node:fs').writeFileSync('e2e-args.json', JSON.stringify(process.argv.slice(2))); process.exit(9);");
    expect(await runQa('e2e', ['--project=preview', '--grep', 'one test'], root)).toBe(9);
    expect(existsSync(resolve(root, 'preflight-ran'))).toBe(true);
    expect(JSON.parse(readFileSync(resolve(root, 'e2e-args.json'), 'utf8'))).toEqual(['test', '--project=preview', '--grep', 'one test']);
    expect(existsSync(leasePath(root))).toBe(false);
  });
  it('blocks E2E screenshots that would overwrite a retained shots directory', async () => {
    keep('test-results/retained/screenshots', ['test-results/shots/render-overview.png']);
    expect(await runQa('e2e', [], root)).toBe(1);
    expect(existsSync(resolve(root, 'test-results/qa-runs'))).toBe(false);
  });
  it('protects a custom Playwright output before preflight or server startup', async () => {
    keep('test-results/pinned');
    expect(await runQa('e2e', ['--output', 'test-results/pinned'], root)).toBe(1);
    expect(existsSync(resolve(root, 'test-results/qa-runs'))).toBe(false);
  });
  it('does not write reports through a symlinked report directory', async () => {
    tool("fs.writeFileSync('started', 'bad');");
    const outside = resolve(root, 'outside'); mkdirSync(outside);
    mkdirSync(resolve(root, 'test-results'));
    symlinkSync(outside, resolve(root, 'test-results/qa-runs'));
    expect(await runQa('perf', [], root)).toBe(1);
    expect(readdirSync(outside)).toEqual([]);
    expect(existsSync(resolve(root, 'started'))).toBe(false);
    expect(existsSync(leasePath(root))).toBe(false);
  });
  it('handles interruption of its own child and retains a terminal report', async () => {
    tool("process.kill(process.ppid, 'SIGINT'); setInterval(() => {}, 1000);");
    expect(await runQa('perf', [], root)).toBe(130);
    expect(existsSync(leasePath(root))).toBe(false);
    const reports = readdirSync(resolve(root, 'test-results/qa-runs'));
    expect(JSON.parse(readFileSync(resolve(root, 'test-results/qa-runs', reports[0]!), 'utf8')).status).toBe('BLOCKED');
  });
});
