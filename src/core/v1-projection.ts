// The first-prototype view of a state: everything proto-2 added removed (P2-00) and the state version
// back at 1 (v2 since P2-07). `hashState` of it is the hash the T20 code gave the same city, which is
// how tests show that the proto-2 storage is neutral (old kinds keep their behaviour, defaults create
// nothing) and that a migrated v1 city kept its buildings, money, date and RNG (P2-07). The result is a
// view for hashing, not a playable state.
// It follows the lists of proto-2 parts (`PROTO2_STATE_PATHS`, `PROTO2_BUILDING_FIELDS`,
// `PROTO2_LAYERS`): a task that adds a saved field there needs no change here. Budget rows (P2-03) are
// cut back to the first-prototype report — its fields, its three expense lines, its 24 months.

import { PROTO2_STATE_PATHS, V1_EXPENSE_LINES, type GameState, type MonthReport } from './state.ts';
import { PROTO2_BUILDING_FIELDS, type Building } from './world/buildings.ts';
import { PROTO2_LAYERS } from './world/world.ts';

type Obj = Record<string, unknown>;

/** How many closed months the first prototype kept (`economy.historyMonths` of T20). */
export const V1_HISTORY_MONTHS = 24;

/** A budget row as the first prototype wrote it. */
function v1Report(r: MonthReport): Obj {
  const expenses = Object.fromEntries(V1_EXPENSE_LINES.map((line) => [line, r.expenses[line]]));
  return { monthStartTick: r.monthStartTick, funds: r.funds, income: r.income, expenses, population: r.population, demand: r.demand };
}

/** The state version of the first prototype. */
const V1_STATE_VERSION = 1;

export function v1Projection(state: GameState): GameState {
  const view: Obj = { ...state, version: V1_STATE_VERSION };
  for (const path of PROTO2_STATE_PATHS) {
    // Copy the parents on the way down, so the state itself is never changed.
    let parent = view;
    for (const key of path.slice(0, -1)) {
      const child: Obj = { ...(parent[key] as Obj) };
      parent[key] = child;
      parent = child;
    }
    delete parent[path[path.length - 1]!];
  }
  const economy = view.economy as Obj;
  economy.history = state.economy.history.slice(-V1_HISTORY_MONTHS).map(v1Report);
  economy.lastMonth = state.economy.lastMonth ? v1Report(state.economy.lastMonth) : null;
  const world: Obj = { ...state.world };
  for (const layer of PROTO2_LAYERS) delete world[layer];
  view.world = world;
  view.buildings = state.buildings.map((b) => {
    const record: Partial<Building> = { ...b };
    for (const field of PROTO2_BUILDING_FIELDS) delete record[field];
    return record;
  });
  return view as unknown as GameState;
}
