/** Serialize official QA commands without changing their fixed build directories. */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { acquireQaLease, assertQaIdle, assertSafePath, repositoryRoot, within } from './qa-lease.ts';
import { assertWritableOutputs } from './qa-files.ts';

const OUTPUTS = {
  e2e: ['test-results/e2e', 'test-results/e2e-dist', 'test-results/e2e-saves', 'test-results/shots', 'playwright-report'],
  perf: ['test-results/perf', 'test-results/perf-dist'],
  shots: ['test-results/shots'],
  bench: ['test-results/bench'],
  verify: [],
} as const;
export type QaAction = keyof typeof OUTPUTS;

export async function runQa(action: QaAction, args: string[], root = repositoryRoot): Promise<number> {
  let release: (() => void) | undefined;
  let stop: ((signal: NodeJS.Signals) => void) | undefined;
  let interrupted: NodeJS.Signals | undefined;
  const signal = (value: NodeJS.Signals): void => { interrupted = value; stop?.(value); };
  const sigint = (): void => signal('SIGINT');
  const sigterm = (): void => signal('SIGTERM');
  const recover = args[0] === '--recover-stale';
  if (recover) args = args.slice(1);
  let reportPath: string | undefined;
  const report: Record<string, unknown> = { action, args, startedAt: new Date().toISOString(), status: 'BLOCKED', commands: [] };
  const save = (): void => {
    if (!reportPath) return;
    const temporary = reportPath + '.tmp';
    writeFileSync(temporary, JSON.stringify(report, null, 2) + '\n');
    renameSync(temporary, reportPath);
  };
  const execute = (program: string, argv: string[]): Promise<number> => new Promise((done, fail) => {
    if (interrupted) { done(130); return; }
    const started = Date.now();
    const child = spawn(program, argv, { cwd: root, stdio: 'inherit', detached: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const kill = (value: NodeJS.Signals): void => {
      if (!child.pid) return;
      try { process.kill(-child.pid, value); } catch { /* Already exited. */ }
    };
    stop = (value) => { kill(value); timer = setTimeout(() => kill('SIGKILL'), 5000); timer.unref(); };
    child.once('error', fail);
    child.once('close', (code, childSignal) => {
      if (timer) clearTimeout(timer);
      if (interrupted) kill('SIGKILL');
      stop = undefined;
      (report.commands as unknown[]).push({ program, args: argv, exitCode: code, signal: childSignal, durationMs: Date.now() - started });
      if (childSignal === 'SIGINT' || childSignal === 'SIGTERM') interrupted ??= childSignal;
      if (code === 130 || code === 143) interrupted ??= code === 130 ? 'SIGINT' : 'SIGTERM';
      done(code ?? (childSignal === 'SIGTERM' ? 143 : 130));
    });
  });
  try {
    release = acquireQaLease(root, action, recover);
    assertQaIdle(root);
    const outputNames: string[] = [...OUTPUTS[action]];
    if (action === 'e2e') {
      for (let i = 0; i < args.length; i++) {
        const arg = args[i]!;
        if (arg === '--config' || arg.startsWith('-c') || arg.startsWith('--config=')) throw Error('Custom Playwright config requires a separate, explicitly reviewed debug run');
        if (arg === '--output' || arg.startsWith('--output=')) {
          const name = arg === '--output' ? args[++i] : arg.slice('--output='.length);
          if (!name || !['test-results', 'playwright-report', '.playwright-mcp'].some((base) => within(resolve(root, name), resolve(root, base)))) throw Error('Custom --output must stay inside disposable QA outputs');
          outputNames.push(name);
        }
      }
    }
    assertWritableOutputs(root, outputNames);
    const path = resolve(root, 'test-results/qa-runs', `${Date.now()}-${randomUUID().slice(0, 8)}.json`);
    assertSafePath(root, path);
    mkdirSync(dirname(path), { recursive: true });
    reportPath = path;
    report.status = 'RUNNING'; save();
    process.on('SIGINT', sigint); process.on('SIGTERM', sigterm);
    let code = 0;
    if (action === 'e2e') {
      code = await execute(process.execPath, [resolve(root, 'tools/e2e-preflight.ts')]);
      if (code === 0) code = await execute(process.execPath, [resolve(root, 'node_modules/@playwright/test/cli.js'), 'test', ...args]);
    } else if (action === 'verify') {
      if (args.length) throw Error('verify does not accept extra arguments');
      for (const name of ['check', 'test', 'build']) {
        code = await execute('npm', ['run', name]);
        if (code !== 0) break;
      }
    } else {
      code = await execute(process.execPath, [resolve(root, `tools/${action}.ts`), ...args]);
    }
    report.status = interrupted ? 'BLOCKED' : code === 0 ? 'PASS' : 'FAIL';
    return interrupted === 'SIGTERM' ? 143 : interrupted ? 130 : code;
  } catch (error) {
    report.status = 'BLOCKED';
    report.error = String(error);
    console.error(String(error));
    return 1;
  } finally {
    process.off('SIGINT', sigint); process.off('SIGTERM', sigterm);
    report.finishedAt = new Date().toISOString();
    if (interrupted) report.signal = interrupted;
    try { save(); } finally { release?.(); }
    if (reportPath) console.log(`QA report: ${reportPath}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const action = process.argv[2];
  if (!action || !Object.hasOwn(OUTPUTS, action)) { console.error('Expected e2e | perf | shots | bench | verify'); process.exitCode = 1; }
  else process.exitCode = await runQa(action as QaAction, process.argv.slice(3));
}
