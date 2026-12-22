// Cities for save tests (not used by the game): a grown town from a command script, and a dense
// 64×64 with ~3 000 buildings at the size limits of PLAN §6.

import { BALANCE } from '../core/config/balance.ts';
import { emptyExpenses, openLedger } from '../core/contracts.ts';
import { fork, nextInt, nextU32 } from '../core/rng.ts';
import type { Command } from '../core/rules/commands.ts';
import { recomputeFields } from '../core/sim/fields.ts';
import { recomputeUtilities } from '../core/sim/utilities.ts';
import { stepTick } from '../core/sim/tick.ts';
import { createNewGame, type GameState, type MonthReport } from '../core/state.ts';
import { perType, RoadType, ZoneType, type BuildingStage, type BuildingState } from '../core/types.ts';
import { addBuilding } from '../core/world/buildings.ts';
import { setZone } from '../core/world/density.ts';

/** A straight road from (x0, y0) to (x1, y1) along one axis. */
export function road(x0: number, y0: number, x1: number, y1: number): Command {
  const path = [];
  const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
  for (let k = 0; k <= n; k++) path.push({ x: x0 + Math.sign(x1 - x0) * k, y: y0 + Math.sign(y1 - y0) * k });
  return { type: 'buildRoad', path };
}

/** Commands by tick for a 64×64 map (same plan as core/determinism.test.ts): growth, utilities, taxes. */
export const TOWN_SCRIPT: readonly [tick: number, cmd: Command][] = [
  [0, { type: 'setCityName', name: 'Savefield' }],
  [0, road(10, 2, 10, 60)],
  [0, road(10, 20, 50, 20)],
  [1, { type: 'zone', rect: { x: 11, y: 10, w: 4, h: 9 }, zone: 'R' }],
  [1, { type: 'zone', rect: { x: 11, y: 21, w: 12, h: 2 }, zone: 'C' }],
  // A gas plant (SC4 air 60 / 12), not coal beside the homes: under its smoke they would stay nearly empty (P5-03, AP-55).
  [1, { type: 'placeBuilding', kind: 'gas_plant', x: 5, y: 12 }],
  [1, { type: 'placeBuilding', kind: 'water_pump', x: 9, y: 16 }],
  [15, { type: 'setTaxRate', zone: 'R', rate: 9 }],
  [40, { type: 'zone', rect: { x: 6, y: 30, w: 4, h: 6 }, zone: 'I' }],
  [100, { type: 'dezone', rect: { x: 11, y: 10, w: 2, h: 2 } }],
  [200, { type: 'bulldoze', rect: { x: 9, y: 40, w: 3, h: 3 } }],
  [415, { type: 'zone', rect: { x: 24, y: 21, w: 8, h: 2 }, zone: 'R' }],
  [500, { type: 'setTaxRate', zone: 'C', rate: 18 }],
  [700, { type: 'setTaxRate', zone: 'C', rate: 6 }],
];

/** Advances `state` from its tick up to `until`, applying the script's commands on their ticks. */
export function runScript(state: GameState, until: number, script = TOWN_SCRIPT): GameState {
  while (state.tick < until) {
    const tick = state.tick;
    stepTick(
      state,
      script.filter(([t]) => t === tick).map(([, cmd]) => cmd),
    );
  }
  return state;
}

export function grownTown(ticks: number, seed = 42): GameState {
  return runScript(createNewGame({ seed, size: 64, createdAt: '2026-11-09T10:00:00.000Z' }), ticks);
}

/**
 * 64×64 with ~3 000 buildings of every kind, stage and state, twenty years in: ids with gaps, ticks in
 * the thousands, a full budget history (120 months), flags and cooldowns — a save as big as PLAN §6 expects.
 */
export function denseCity(target = 3000): GameState {
  const state = createNewGame({ seed: 7, size: 64, createdAt: '2026-11-09T10:00:00.000Z' });
  const { world } = state;
  const rng = fork(7, 0x5a7e);
  world.tree.fill(0);
  state.tick = 20 * 360 + 15;
  const states: BuildingState[] = ['active', 'active', 'active', 'active', 'construction', 'abandoned'];
  for (let y = 0; y < world.height && state.buildings.length < target; y++) {
    for (let x = 0; x < world.width && state.buildings.length < target; x++) {
      const i = y * world.width + x;
      if (world.road[i] !== RoadType.None || world.building[i] !== 0) continue;
      if (x % 9 === 0) {
        world.road[i] = RoadType.Road;
        continue;
      }
      state.nextBuildingId += nextInt(rng, 3); // cleared and merged ids leave gaps
      const utility = nextInt(rng, 200) === 0;
      const kind = utility ? 'water_pump' : (['R', 'C', 'I'] as const)[nextInt(rng, 3)]!;
      if (!utility) setZone(world, i, ZoneType[kind as 'R' | 'C' | 'I'], 'high');
      const bornAt = nextInt(rng, state.tick);
      // Drawn in the order of the fields, as before proto-4: the same city.
      const level = utility ? 1 : ((1 + nextInt(rng, 3)) as BuildingStage);
      const variant = utility ? nextU32(rng) : nextInt(rng, 16);
      const kindState = states[nextInt(rng, states.length)]!;
      addBuilding(state, {
        kind,
        x,
        y,
        w: 1,
        h: 1,
        stage: level,
        variant,
        state: kindState,
        // A placed kind is abandoned only as a ruin (proto-4, P4-00): a sunk pump.
        ...(utility && kindState === 'abandoned' ? { abandonCause: 'sinkhole' as const } : {}),
        readyAt: bornAt + 30,
        bornAt,
        troubleMonths: nextInt(rng, 3),
      });
    }
  }
  recomputeFields(state);
  // The power grids of the stamped buildings (P4-01: `stats.powerGrids` follows the conductors).
  recomputeUtilities(state);
  // A full history (P2-03: `finance.historyMonths`), each month with its cash flow.
  const months = BALANCE.finance.historyMonths;
  let funds = 120_000;
  for (let m = 0; m < months; m++) {
    const income = { R: 4_100 + m, C: 2_200 + m, I: 1_900 + m };
    const expenses = { ...emptyExpenses(), roads: 900, power: 1_000, water: 640, parks: 75 + (m % 4) * 15 };
    const taxes = income.R + income.C + income.I;
    let operating = 0;
    for (const v of Object.values(expenses)) operating += v;
    const capital = (m % 5) * 350;
    const openingFunds = funds;
    funds += taxes - operating - capital;
    const report: MonthReport = {
      monthStartTick: state.tick - 15 - (months - m) * 30,
      funds,
      income,
      expenses,
      population: 31_000 + m * 120,
      demand: { R: 12.5 - m / 10, C: -3.25, I: 8 },
      populationByType: perType((t) => (t === 'R1' ? 20_000 + m * 80 : t === 'R2' ? 11_000 + m * 40 : t === 'IA' ? 0 : 1_200 + m)),
      populationForTaxes: 31_000 + m * 120,
      populationEnd: 31_000 + m * 120,
      gambling: 0,
      operatingNet: taxes - operating,
      cashflow: { openingFunds, taxes, gambling: 0, loanDraws: 0, capitalOutflows: capital, operatingExpenses: operating, principalPaid: 0, closingFunds: funds },
    };
    state.economy.history.push(report);
    state.economy.lastMonth = report;
  }
  state.economy.funds = funds;
  state.economy.ledger = openLedger(funds);
  state.flags = { 'milestone_population:1000': true, 'first_building:R': true };
  state.cooldowns = { power_shortage: 230, high_unemployment: 236 };
  return state;
}
