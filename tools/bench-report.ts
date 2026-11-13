// Results of `npm run bench` (tools/bench.ts, T19): statistics, the console table and the PASS/FAIL
// rows of PLAN §6 that a Node run checks.

import type { SimMapSize } from '../src/core/state.ts';
import type { StrategyName } from './strategies/index.ts';

export interface Scenario {
  size: SimMapSize;
  strategy: StrategyName;
}

export interface Stats {
  n: number;
  mean: number;
  p95: number;
  max: number;
}

export function stats(xs: readonly number[]): Stats {
  if (xs.length === 0) return { n: 0, mean: 0, p95: 0, max: 0 };
  const sorted = [...xs].sort((a, b) => a - b);
  return {
    n: xs.length,
    mean: xs.reduce((a, b) => a + b, 0) / xs.length,
    p95: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!,
    max: sorted[sorted.length - 1]!,
  };
}

export interface SaturationResult {
  years: number;
  saturated: boolean;
  seconds: number;
  buildings: number;
  population: number;
}

export interface EditResult {
  name: string;
  ms: Stats;
}

export interface SaveResult {
  bytes: number;
  serializeMs: number;
  loadMs: number;
}

export interface ScenarioResult extends Scenario {
  seed: number;
  saturation: SaturationResult;
  ticks: number;
  tick: Stats;
  month: Stats;
  daily: Record<string, Stats>;
  monthly: Record<string, Stats>;
  edits: EditResult[];
  save: SaveResult;
  hash: string;
}

const ms = (s: Stats): string => `${s.mean.toFixed(3).padStart(8)} ${s.p95.toFixed(3).padStart(8)} ${s.max.toFixed(3).padStart(8)}`;

export function printScenario(r: ScenarioResult, log: (s: string) => void): void {
  log(`  ${r.ticks} ticks (${r.month.n} month ends), ms       mean      p95      max`);
  log(`  tick                         ${ms(r.tick)}`);
  for (const [name, s] of Object.entries(r.daily)) log(`    daily ${name.padEnd(20)} ${ms(s)}`);
  log(`  month end (all monthly)      ${ms(r.month)}`);
  for (const [name, s] of Object.entries(r.monthly)) log(`    monthly ${name.padEnd(18)} ${ms(s)}`);
  for (const e of r.edits) log(`  edit ${e.name.padEnd(23)} ${ms(e.ms)}   (${e.ms.n} edits)`);
  log(`  save ${r.save.serializeMs.toFixed(1)} ms, load ${r.save.loadMs.toFixed(1)} ms, ${Math.round(r.save.bytes / 1024)} KB; hash ${r.hash}`);
}

export interface Check {
  metric: string;
  budget: string;
  actual: string;
  pass: boolean;
}

/**
 * Save file budget of a dense 64×64 in KB: 200 in the first prototype, 240 once proto-2 added the
 * density layer and five building columns (P2-D12), provisionally 320 with the full 120-month budget
 * history of P2-03 (P2-D18, proto-2 PLAN §7) until P2-07/P2-13 measure real v2 saves. The same number
 * as `format.test.ts`.
 */
export const SAVE_BUDGET_KB_64 = 320;

/**
 * PLAN §6 rows a Node run checks. 128×128 has no rows in PLAN; it is held to the 64×64 budgets
 * scaled by the area (×4), the 256 tick row interpolates between them (D-46).
 */
export function checks(results: readonly ScenarioResult[]): Check[] {
  const out: Check[] = [];
  const f = (n: number): string => n.toFixed(3);
  for (const r of results) {
    const name = `${r.size}×${r.size} ${r.strategy}`;
    const scale = r.size === 128 ? 4 : 1;
    if (r.size === 64 || r.size === 128) {
      const note = scale > 1 ? ' (×4 area)' : '';
      out.push({ metric: `Tick, ${name}`, budget: `≤ ${1 * scale} ms mean${note}`, actual: `${f(r.tick.mean)} ms`, pass: r.tick.mean <= 1 * scale });
      out.push({ metric: `Month recompute, ${name}`, budget: `≤ ${5 * scale} ms (p95)${note}`, actual: `${f(r.month.p95)} ms (max ${f(r.month.max)})`, pass: r.month.p95 <= 5 * scale });
      out.push({
        metric: `Save / load, ${name}`,
        budget: `≤ ${200 * scale} ms, ≤ ${SAVE_BUDGET_KB_64 * scale} KB${note}`,
        actual: `${r.save.serializeMs.toFixed(1)} / ${r.save.loadMs.toFixed(1)} ms, ${Math.round(r.save.bytes / 1024)} KB`,
        pass:
          r.save.serializeMs <= 200 * scale &&
          r.save.loadMs <= 200 * scale &&
          r.save.bytes <= SAVE_BUDGET_KB_64 * 1024 * scale,
      });
    }
    if (r.size === 256) {
      out.push({ metric: `Tick, ${name}`, budget: '≤ 10 ms mean', actual: `${f(r.tick.mean)} ms (p95 ${f(r.tick.p95)})`, pass: r.tick.mean <= 10 });
    }
  }
  return out;
}
