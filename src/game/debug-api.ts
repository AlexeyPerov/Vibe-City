// window.__city — debug and test hook (ARCHITECTURE §10). T02, T13 and T14 add the remaining methods.

import { hashState } from '../core/hash.ts';
import type { Command, ValidationResult } from '../core/rules/commands.ts';
import { dateOf, formatDate, type GameDate } from '../core/sim/clock.ts';
import type { PerZone } from '../core/state.ts';
import type { Building } from '../core/world/buildings.ts';
import { getBuildingAt } from '../core/world/buildings.ts';
import { idx, inBounds, LAYER_NAMES, type LayerName } from '../core/world/world.ts';
import { isSpeed, type Speed } from './loop.ts';
import type { GameSession } from './session.ts';

export interface DebugSnapshot {
  name: string;
  seed: number;
  tick: number;
  date: GameDate;
  dateLabel: string;
  speed: Speed;
  funds: number;
  taxRates: PerZone<number>;
  pendingCommands: number;
}

export type TileInfo = { x: number; y: number } & Record<LayerName, number> & { buildingInfo: Building | null };

export interface CityDebugApi {
  getSnapshot(): DebugSnapshot;
  /** All layers of a tile plus its building; `null` outside the map. */
  getTile(x: number, y: number): TileInfo | null;
  dispatch(cmd: Command): ValidationResult;
  step(ticks?: number): DebugSnapshot;
  setSpeed(speed: Speed): void;
  hash(): string;
}

declare global {
  interface Window {
    __city?: CityDebugApi;
  }
}

export function createDebugApi(session: GameSession): CityDebugApi {
  const getSnapshot = (): DebugSnapshot => {
    const { state } = session;
    return {
      name: state.meta.name,
      seed: state.meta.seed,
      tick: state.tick,
      date: dateOf(state.tick),
      dateLabel: formatDate(state.tick),
      speed: session.speed,
      funds: state.economy.funds,
      taxRates: { ...state.economy.taxRates },
      pendingCommands: session.pendingCommands.length,
    };
  };

  return {
    getSnapshot,
    getTile(x, y) {
      const { world } = session.state;
      if (!inBounds(world, x, y)) return null;
      const i = idx(world, x, y);
      const layers = Object.fromEntries(LAYER_NAMES.map((name) => [name, world[name][i] ?? 0]));
      const building = getBuildingAt(session.state, x, y);
      return { x, y, ...(layers as Record<LayerName, number>), buildingInfo: building ? { ...building } : null };
    },
    dispatch: (cmd) => session.dispatch(cmd),
    step(ticks = 1) {
      session.step(ticks);
      return getSnapshot();
    },
    setSpeed(speed) {
      if (!isSpeed(speed)) throw new RangeError(`Speed must be 0..3, got ${String(speed)}`);
      session.setSpeed(speed);
    },
    hash: () => hashState(session.state),
  };
}

export function installDebugApi(session: GameSession): CityDebugApi {
  const api = createDebugApi(session);
  window.__city = api;
  return api;
}
