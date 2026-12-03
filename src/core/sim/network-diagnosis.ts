// Why a building or a lot has no power or no water (P4-07, GAME_DESIGN proto-4 §11): the cause in the networks, with
// the numbers the player needs and where the fix goes. Read-only — the rules are power-grid.ts and water-grid.ts; this
// names what they decided, so the growth checklist, the inspector and the city summary say the same thing.
//
// Power (a footprint's anchor tile not lit in the `power` layer):
// - `rolling_blackout` — its grid has a working plant but is short: the month's dark part (AP-24);
// - `power_short` — its grid has power, none to spare for it (a reservation of the month);
// - `no_power_reach` — its grid has no working plant while another grid does: a power line would bring it; the
//   distance is the line tiles of the cheapest route (`lineRoute`), the target its first tile;
// - `grid_without_plant` — no grid of the city has a working plant: build one.
// Water (the anchor not watered in the `water` layer):
// - `no_pipe_reach` — no network's pipes or water buildings within 6 tiles; the distance to the nearest pipe tile;
// - `water_radius_shrunk` — its network has water but too little: the farthest go dry (AP-27); `share` = supply / use;
// - `pump_polluted` — its network's pumps and towers stand in water polluted above 512 (P4-04); the target one of them;
// - `pipe_broken` — a broken pipe cuts its network off its pumps (P4-05); the target the broken tile;
// - `network_without_pump` — its pipes have no working pump or tower at all;
// - `water_short` — its network has water, none to spare for it.

import { BALANCE } from '../config/balance.ts';
import { producesFor } from '../config/civic.ts';
import type { GameState } from '../state.ts';
import type { TileIndex, TileRect } from '../types.ts';
import { PipeCode } from '../world/world.ts';
import { gridAt, lineRoute } from './power-grid.ts';
import { footprintWater, UNWATERED, waterFieldOf } from './water-grid.ts';
import { pumpPolluted, waterPollutionField } from './water-pollution.ts';

export type PowerCause = 'rolling_blackout' | 'power_short' | 'no_power_reach' | 'grid_without_plant';
export type WaterCause = 'no_pipe_reach' | 'water_radius_shrunk' | 'pump_polluted' | 'pipe_broken' | 'network_without_pump' | 'water_short';
export type NetworkCause = PowerCause | WaterCause;

export const POWER_CAUSES: readonly PowerCause[] = ['rolling_blackout', 'power_short', 'no_power_reach', 'grid_without_plant'];
export const WATER_CAUSES: readonly WaterCause[] = ['no_pipe_reach', 'water_radius_shrunk', 'pump_polluted', 'pipe_broken', 'network_without_pump', 'water_short'];

export interface NetworkDiagnosis {
  cause: NetworkCause;
  /**
   * `no_power_reach`: the line tiles a route to a powered grid needs; `no_pipe_reach`: tiles (Chebyshev) to the nearest
   * pipe; `water_radius_shrunk`: the footprint's distance from its network's pipes; `null` when unknown or none.
   */
  distance: number | null;
  /** How far the network reaches: power 4 tiles (`powerLine.reach`), water 6 (`pipe.reach`). */
  reach: number;
  /** `water_radius_shrunk`: the share of the network's use its pumps cover, 0..1; `null` otherwise. */
  share: number | null;
  /** Where the fix goes: the first tile of the line route, the nearest pipe, a polluted pump, a broken tile. */
  target: TileIndex | null;
  /** Supply and demand of its grid or network (MWh or m³ a month); 0 without one. */
  supply: number;
  demand: number;
}

/** How far to look for the nearest pipe (tiles, Chebyshev). */
const PIPE_SEARCH = 24;

function diagnosis(cause: NetworkCause, reach: number, extra: Partial<NetworkDiagnosis> = {}): NetworkDiagnosis {
  return { cause, distance: null, reach, share: null, target: null, supply: 0, demand: 0, ...extra };
}

/** Why the footprint `at` has no power now; `null` when its anchor tile has it. */
export function powerDiagnosis(state: GameState, at: TileRect): NetworkDiagnosis | null {
  const { world } = state;
  const anchor = at.y * world.width + at.x;
  if (world.power[anchor] === 1) return null;
  const reach = BALANCE.networks.powerLine.reach;
  const grid = gridAt(state, anchor);
  const own = grid > 0 ? state.stats.powerGrids[grid - 1] : undefined;
  if (own && own.supply > 0) {
    return diagnosis(own.demand > own.supply ? 'rolling_blackout' : 'power_short', reach, { supply: own.supply, demand: own.demand });
  }
  const powered = (g: number): boolean => (state.stats.powerGrids[g - 1]?.supply ?? 0) > 0;
  if (!state.stats.powerGrids.some((g) => g.supply > 0)) return diagnosis('grid_without_plant', reach, { demand: own?.demand ?? 0 });
  const route = grid > 0 ? lineRoute(state, grid, powered) : null;
  const first = route?.[0];
  return diagnosis('no_power_reach', reach, {
    distance: route ? route.length : null,
    target: first ? first.y * world.width + first.x : null,
    demand: own?.demand ?? 0,
  });
}

/** The nearest whole or broken pipe tile to a footprint (Chebyshev, up to `PIPE_SEARCH`): its index and distance. */
function nearestPipe(state: GameState, at: TileRect): { tile: TileIndex; distance: number } | null {
  const { width, height, pipe } = state.world;
  for (let d = 1; d <= PIPE_SEARCH; d++) {
    const x0 = at.x - d;
    const y0 = at.y - d;
    const x1 = at.x + at.w - 1 + d;
    const y1 = at.y + at.h - 1 + d;
    for (let y = Math.max(0, y0); y <= Math.min(height - 1, y1); y++) {
      for (let x = Math.max(0, x0); x <= Math.min(width - 1, x1); x++) {
        if (y !== y0 && y !== y1 && x !== x0 && x !== x1) continue; // the ring at distance d only
        const i = y * width + x;
        if (pipe[i] !== PipeCode.None) return { tile: i, distance: d };
      }
    }
  }
  return null;
}

/** Why the footprint `at` has no water now; `null` when its anchor tile is watered. */
export function waterDiagnosis(state: GameState, at: TileRect): NetworkDiagnosis | null {
  const { world } = state;
  const anchor = at.y * world.width + at.x;
  if (world.water[anchor] === 1) return null;
  const reach = BALANCE.networks.pipe.reach;
  const field = waterFieldOf(state);
  const { network, dist } = footprintWater(world, field, at);
  if (dist === UNWATERED || network === 0) {
    const near = nearestPipe(state, at);
    return diagnosis('no_pipe_reach', reach, { distance: near?.distance ?? null, target: near?.tile ?? null });
  }
  const stats = state.stats.waterGrids[network - 1] ?? { supply: 0, demand: 0 };
  const numbers = { supply: stats.supply, demand: stats.demand };
  if (stats.supply > 0) {
    if (stats.demand > stats.supply) return diagnosis('water_radius_shrunk', reach, { ...numbers, distance: dist, share: stats.supply / stats.demand });
    return diagnosis('water_short', reach, { ...numbers, distance: dist });
  }
  // No water at all in its network: a polluted pump, a broken pipe that cut it off, or no pump.
  const pollution = waterPollutionField(state);
  for (let k = 0; k < state.buildings.length; k++) {
    const b = state.buildings[k]!;
    if (producesFor(b.kind) !== 'water' || field.producerNetwork[k] !== network) continue;
    if (b.state === 'active' && pumpPolluted(pollution, world.width, b)) return diagnosis('pump_polluted', reach, { ...numbers, target: b.y * world.width + b.x });
  }
  const { width, pipe } = world;
  for (let i = 0; i < pipe.length; i++) {
    if (pipe[i] !== PipeCode.Broken) continue;
    const x = i % width;
    for (const j of [i - width, i + width, x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1]) {
      if (j >= 0 && j < pipe.length && field.dist[j] === 0 && field.network[j] === network) return diagnosis('pipe_broken', reach, { ...numbers, target: i });
    }
  }
  return diagnosis('network_without_pump', reach, numbers);
}
