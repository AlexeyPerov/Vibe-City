// First steps of a new city (the HUD's checklist, DECISIONS P2-D49): which of them the city and the
// session have done now. Read from the state as it is, never from clicks, so a loaded city shows what
// it already has, the steps can be done in any order, and one that is undone (a road bulldozed, the
// clock paused) opens again. DOM-free; the UI snapshot carries the result.

import { powerDiagnosis, waterDiagnosis } from '../core/sim/network-diagnosis.ts';
import type { TileCoord } from '../core/types.ts';
import { producesFor } from '../core/config/civic.ts';
import { HIGHWAY_NET } from '../core/rules/roads.ts';
import { gridAt, gridPowered } from '../core/sim/power-grid.ts';
import { WaterCode } from '../core/sim/water-grid.ts';
import type { GameState } from '../core/state.ts';
import { RoadType, ZoneType } from '../core/types.ts';
import type { Speed } from './loop.ts';

/** The checklist in its order: README "How to play" (roads, zones, power and water, the clock). */
export const FIRST_STEP_IDS = ['road', 'homes', 'jobs', 'power', 'water', 'clock'] as const;
export type FirstStepId = (typeof FIRST_STEP_IDS)[number];

/** Done or not, per step. */
export type FirstStepsProgress = Record<FirstStepId, boolean>;

/** The steps the city itself holds (a save keeps them); the clock is the session's. */
export const CITY_STEP_IDS: readonly FirstStepId[] = FIRST_STEP_IDS.filter((id) => id !== 'clock');

/**
 * What is done now:
 * - `road`: a street (not the highway) connected to the highway;
 * - `homes` / `jobs`: an R / a C or I tile with road access (within `roads.accessRadius` of a connected
 *   road; the highway counts), built on or not — a zone out of reach grows nothing;
 * - `power`: an R/C/I lot (built on or not) in a power grid with a working plant (P4-01: a plant powers the
 *   zones within 4 tiles of its grid, a power line carries it farther);
 * - `water`: an R/C/I lot (built on or not) watered by a working network (P4-02: 6 tiles from its pipes);
 * - `clock`: the clock runs (`speed` > 0).
 * Stops scanning as soon as everything it looks for is found.
 */
export function firstStepsProgress(state: GameState, speed: Speed): FirstStepsProgress {
  const { world } = state;
  const { road, roadNet, zone, access } = world;
  let hasRoad = false;
  let homes = false;
  let jobs = false;
  for (let i = 0; i < road.length && !(hasRoad && homes && jobs); i++) {
    if (!hasRoad && road[i] === RoadType.Road && roadNet[i] === HIGHWAY_NET) hasRoad = true;
    const z = zone[i];
    if (z === ZoneType.None || access[i] !== 1) continue;
    if (z === ZoneType.R) homes = true;
    else if (z === ZoneType.C || z === ZoneType.I) jobs = true;
  }
  let power = false;
  if (state.stats.powerSupply > 0) {
    for (let i = 0; i < zone.length && !power; i++) {
      const z = zone[i];
      if ((z === ZoneType.R || z === ZoneType.C || z === ZoneType.I) && gridPowered(state, gridAt(state, i))) power = true;
    }
  }
  let water = false;
  if (state.stats.waterSupply > 0) {
    for (let i = 0; i < zone.length && !water; i++) {
      const z = zone[i];
      if ((z === ZoneType.R || z === ZoneType.C || z === ZoneType.I) && world.water[i] === WaterCode.On) water = true;
    }
  }
  return { road: hasRoad, homes, jobs, power, water, clock: speed > 0 };
}

/** Every step the city holds is done: a grown city (the checklist leaves it alone). */
export function cityStepsDone(progress: FirstStepsProgress): boolean {
  return CITY_STEP_IDS.every((id) => progress[id]);
}

export function allStepsDone(progress: FirstStepsProgress): boolean {
  return FIRST_STEP_IDS.every((id) => progress[id]);
}

/** The first open step in the checklist's order, `null` when all are done. */
export function nextStep(progress: FirstStepsProgress): FirstStepId | null {
  return FIRST_STEP_IDS.find((id) => !progress[id]) ?? null;
}

/**
 * Where a power line or pipes would connect the zones (P4-07, First steps' Line and Pipes buttons): the first R/C/I lot
 * without the resource — power: the first tile of the shortest line to a powered grid (`powerDiagnosis`), or the lot
 * when the city has no plant; water: the nearest pipe to the lot, or the lot. `null` when every lot has it.
 */
export function networkGap(state: GameState, resource: 'power' | 'water'): TileCoord | null {
  const { world } = state;
  const { zone, width } = world;
  for (let i = 0; i < zone.length; i++) {
    const z = zone[i];
    if (z !== ZoneType.R && z !== ZoneType.C && z !== ZoneType.I) continue;
    if (world[resource][i] === 1) continue;
    const lot = { x: i % width, y: Math.floor(i / width), w: 1, h: 1 };
    const d = resource === 'power' ? powerDiagnosis(state, lot) : waterDiagnosis(state, lot);
    const target = d?.target ?? i;
    return { x: target % width, y: Math.floor(target / width) };
  }
  return null;
}
