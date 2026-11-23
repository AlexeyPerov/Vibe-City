# QA outputs and maintenance

The npm commands `test:e2e`, `perf`, `shots`, `bench` and `verify` share one checkout-wide
lease at `test-results/.qa/.qa-lease.json`. They take it before preflight, builds or child
processes start, and release it after completion or handled interruption. A competing
command fails before starting its checks. Child exit codes are preserved; small terminal
reports live in `test-results/qa-runs/`. A report of a build is not browser acceptance.

The existing fixed build directories remain `test-results/e2e-dist` and
`test-results/perf-dist`; there is no cache of per-run builds. `verify` still executes
`check`, `test`, then `build`. No new dependency, branch or worktree is required.

Direct `node tools/perf.ts`, `node tools/shots.ts`, `node tools/bench.ts` and
`npx playwright test` bypass the lease and are debug commands. Use the npm entry points
for ordinary QA. Recognized active direct tools and preview servers in this checkout
also block managed QA and cleanup. Detection uses `ps` and `/proc/<pid>/cwd` or `lsof`,
with an absolute checkout path as fallback. This is cooperative process protection, not
an OS sandbox for arbitrary commands. Do not edit `src/` during browser QA.

## Selected diagnostics

Keep a minimal selected set in `test-results/retained/<name>/`, outside the directories
that Playwright clears or the exporters overwrite. Put a `.qa-keep.json` in that folder:

```json
{
  "reason": "Open renderer issue",
  "owner": "task name",
  "removeWhen": "A verified fix supersedes these diagnostics",
  "dependencies": ["test-results/retained/reference-build"]
}
```

`reason`, `owner` and `removeWhen` must be nonempty strings. `dependencies` is optional;
its entries are paths from the repository root, confined to the disposable output roots.
List every required dependency explicitly: reports and binary files are preserved as
bytes, not recursively interpreted as dependency manifests. A protected folder and all
explicit dependencies survive cleanup regardless of age. Broken markers fail closed.

The runner checks fixed writer directories before invoking any tool, including the
shared `test-results/shots` used by E2E screenshots. A protected E2E
trace would otherwise be deleted by Playwright itself; a protected `perf-dist` would be
replaced by `perf --build`. In these cases the runner blocks and explains the protected
path. Copy only the selected diagnostic files or the required static build to `retained`,
verify them, update dependencies and then retry. Do not remove protection to bypass it.
Custom E2E `--output` is checked as well and must stay within the disposable output roots;
a custom Playwright configuration requires a separately reviewed debug run.

## Cleanup

```sh
npm run clean:local                                      # read-only preview
npm run clean:local -- --apply                            # apply eligible cleanup
npm run clean:local -- --path test-results/shots/own.png  # inspect only your output
npm run clean:local -- --path test-results/shots/own.png --completed --apply
```

Default cleanup keeps unprotected outputs for at least 48 hours. `--completed` removes
that freshness buffer only for an explicit `--path` owned by a completed task; it never
overrides a retention marker, dependency, tracked file, symlink or active process.
Preview before applying. The cleaner rechecks protection and freshness under the shared
lease and removes only eligible descendants of `test-results`, `playwright-report` and
`.playwright-mcp`. One retained folder does not protect its unrelated siblings.

`specs/`, source code, art, fixtures, user `saves/`, the developer's `dist/`, `node_modules`
and Git are outside cleanup scope. Project copies containing `.git` and symlinks are kept
for explicit review. After a task, remove only your unnecessary outputs and preview
processes; name anything left and its reason. Do not archive every run or copy a project
inside its own outputs. All of `specs/` remains tracked, and the local rules prohibiting
new branches/worktrees without an explicit request still apply.

## Interrupted owners

A killed process can leave a lease. Inspect its label, PID, host and process start time.
There is no implicit expiry: a live, remote or unreadable owner is never recovered.
After confirming a stale local owner, retry with `--recover-stale` as the first wrapper
argument, for example:

```sh
npm run test:e2e -- --recover-stale tests/e2e/main-scenario.spec.ts
npm run clean:local -- --apply --recover-stale
```

Recovery itself is serialized. An interrupted recovery marker requires manual owner
inspection; do not delete it or a lease blindly. Direct QA that remains alive continues
to block a new run even after stale-lease recovery. The tools never kill other owners.
