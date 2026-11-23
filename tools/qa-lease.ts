/** One checkout-wide lease for QA writers and cleanup. No implicit stale recovery. */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repositoryRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
export const leasePath = (root: string): string => resolve(root, 'test-results/.qa/.qa-lease.json');
export const within = (path: string, parent: string): boolean => path === parent || path.startsWith(parent + sep);

export function assertSafePath(root: string, path: string): void {
  const rel = relative(root, path);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw Error(`Outside QA root: ${path}`);
  let current = root;
  for (const part of rel.split(sep)) {
    current = resolve(current, part);
    if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error(`Symlinked QA path: ${current}`);
  }
}

export interface LeaseOwner {
  version: 1;
  token: string;
  pid: number;
  host: string;
  started: string;
  label: string;
}
const identity = (pid: number): string | null => {
  try { process.kill(pid, 0); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return null;
    throw Error(`QA process identity is uncertain: ${pid}`, { cause: error });
  }
  try { return execFileSync('ps', ['-p', String(pid), '-o', 'lstart='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch (error) {
    try { process.kill(pid, 0); }
    catch (probe) { if ((probe as NodeJS.ErrnoException).code === 'ESRCH') return null; }
    throw Error(`QA process start time is uncertain: ${pid}`, { cause: error });
  }
};
function ownerAt(path: string): LeaseOwner {
  const value = JSON.parse(readFileSync(path, 'utf8')) as LeaseOwner;
  if (value.version !== 1 || !value.token || !Number.isSafeInteger(value.pid) || value.pid <= 0 || !value.host || !value.started)
    throw Error(`Unreadable QA lease; inspect manually: ${path}`);
  return value;
}

export function acquireQaLease(root: string, label: string, recoverStale = false): () => void {
  const path = leasePath(root);
  assertSafePath(root, path);
  mkdirSync(dirname(path), { recursive: true });
  const owner: LeaseOwner = { version: 1, token: randomUUID(), pid: process.pid, host: hostname(), started: identity(process.pid)!, label };
  const claim = (): void => writeFileSync(path, JSON.stringify(owner) + '\n', { flag: 'wx' });
  try { claim(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const previous = ownerAt(path);
    const stale = previous.host === hostname() && identity(previous.pid) !== previous.started;
    if (!recoverStale || !stale) throw Error(`QA busy: ${previous.label} (pid ${previous.pid}); ${stale ? 'confirmed stale: use --recover-stale' : 'owner active or uncertain'}`);
    const recovery = path + '.recovering';
    assertSafePath(root, recovery);
    writeFileSync(recovery, owner.token, { flag: 'wx' });
    try {
      if (ownerAt(path).token !== previous.token) throw Error('QA lease changed during recovery');
      unlinkSync(path);
      claim();
    } finally { unlinkSync(recovery); }
  }
  return () => {
    if (ownerAt(path).token !== owner.token) throw Error('Cannot release another QA owner');
    unlinkSync(path);
  };
}

/** Protect already-running direct/debug tools too; never stop or adopt their processes. */
export function activeQaProcesses(root: string): string[] {
  const result: string[] = [];
  const lines = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n');
  for (const line of lines) {
    const match = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!match || Number(match[1]) === process.pid || !/^node(?:js)?$/.test(basename(match[2]!))) continue;
    const command = match[3]!;
    if (!/(?:playwright(?:\/test)?\/(?:cli|lib\/worker\/workerProcessEntry)\.js|\.bin\/playwright\s+test|(?:^|\/)tools\/(?:perf|shots|bench)\.ts|(?:vite|vite\.js)\s+preview)/.test(command)) continue;
    let cwd: string | undefined;
    try { cwd = readlinkSync(`/proc/${match[1]}/cwd`); }
    catch {
      try {
        cwd = execFileSync('lsof', ['-a', '-p', match[1]!, '-d', 'cwd', '-Fn'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').find((s) => s.startsWith('n'))?.slice(1);
      } catch { /* Fall back only to an absolute checkout path in the command. */ }
    }
    if ((cwd && within(resolve(cwd), root)) || (!cwd && command.includes(root + sep))) result.push(`${match[1]} ${command}`);
  }
  return result;
}

export function assertQaIdle(root: string): void {
  const active = activeQaProcesses(root);
  if (active.length) throw Error(`QA busy: direct/debug process still active:\n${active.join('\n')}`);
}
