// What the info panel shows about one tile (T13): zone, road and access, the building on it with
// its capacity and needs, the derived layers and why it does not grow (T15). Plain data built from
// the GameState, DOM-free.

import { placeableSpec } from '../core/config/civic.ts';
import type { FacilityStatus } from '../core/contracts.ts';
import { HIGHWAY_NET } from '../core/rules/roads.ts';
import {
  desirabilityDrags,
  getDevelopmentBlockers,
  growthChance,
  type Blocker,
  type DesirabilityDrag,
} from '../core/sim/blockers.ts';
import { monthIndexOf } from '../core/sim/clock.ts';
import { capacityOf } from '../core/sim/economy.ts';
import { isParkBuilding, parkStatus } from '../core/sim/parks.ts';
import { consumptionOf } from '../core/sim/utilities.ts';
import type { GameState } from '../core/state.ts';
import {
  buildingClassOf,
  isZoneKey,
  RoadType,
  zoneKeyOf,
  type BuildingClass,
  type BuildingKind,
  type BuildingLevel,
  type BuildingState,
  type StageKey,
  type ZoneKey,
} from '../core/types.ts';
import { getBuildingAt, stageKeyOf, type Building } from '../core/world/buildings.ts';
import { idx, inBounds } from '../core/world/world.ts';

export interface UtilityOutput {
  resource: 'power' | 'water';
  /** Output while working. */
  capacity: number;
  /** Producing now (has road access to the network; a pump also needs power). */
  working: boolean;
}

export interface BuildingDetails {
  id: number;
  kind: BuildingKind;
  /** R/C/I (`zone`), power plant or water pump (`utility`), park, service or waste plant (`civic`). */
  class: BuildingClass;
  level: BuildingLevel;
  w: 1 | 2;
  h: 1 | 2;
  /** Stage of an R/C/I building, `big` for a merged 2×2; `null` for every other kind. */
  stage: StageKey | null;
  state: BuildingState;
  /** Residents (R) or jobs (C, I) while active; 0 under construction or abandoned. */
  capacity: number;
  capacityUnit: 'residents' | 'jobs' | null;
  /** Power plant and water pump: what they produce. */
  output: UtilityOutput | null;
  /** Monthly upkeep from the catalog (utilities; civic buildings at 100% funding until P2-03 scales it). */
  upkeep: number;
  /**
   * Whether a civic building works and the first reason if not (parks: construction, no road, no
   * funding); upkeep is due either way. `null` for R/C/I, utilities and kinds whose task adds it later.
   */
  status: FacilityStatus | null;
  /** Consumption on the current stage while active. */
  powerUse: number;
  waterUse: number;
  /** Whole months since the building appeared. */
  ageMonths: number;
  /** Days left until construction ends; `null` unless under construction. */
  readyInDays: number | null;
  /** Months in a row without the requirements of its stage. */
  troubleMonths: number;
}

/** "Why isn't it growing?" (T15). */
export interface TileGrowth {
  /** Most urgent first (a building losing its stage leads); empty: the tile develops. */
  blockers: Blocker[];
  /** Monthly chance of the next step when nothing blocks it; `null` when no step is possible. */
  chance: number | null;
  /** What pulls the tile's desirability down, worst first — only when low desirability is a reason. */
  drags: { term: DesirabilityDrag; value: number }[];
}

export interface TileDetails {
  x: number;
  y: number;
  zone: ZoneKey | null;
  road: 'road' | 'highway' | null;
  /** A road tile that is part of the highway's network. */
  roadConnected: boolean;
  /** A road connected to the highway within reach (GAME_DESIGN §3). */
  access: boolean;
  tree: boolean;
  power: boolean;
  water: boolean;
  /** 0..100, as of the end of last month. */
  pollution: number;
  desirability: number;
  building: BuildingDetails | null;
  /** Why the tile does not develop; `null` on power plants and water pumps (they never grow). */
  growth: TileGrowth | null;
}

function describeGrowth(state: GameState, x: number, y: number): TileGrowth {
  const blockers = getDevelopmentBlockers(state, x, y);
  const low = blockers.some((b) => b.code === 'low_desirability');
  return {
    blockers,
    chance: growthChance(state, x, y, blockers),
    drags: low ? desirabilityDrags(state, x, y) : [],
  };
}

function describeBuilding(state: GameState, b: Building): BuildingDetails {
  const { world } = state;
  const active = b.state === 'active';
  const cls = buildingClassOf(b.kind);
  let stage: StageKey | null = null;
  let capacity = 0;
  let capacityUnit: BuildingDetails['capacityUnit'] = null;
  let output: UtilityOutput | null = null;
  let upkeep = 0;
  if (isZoneKey(b.kind)) {
    stage = stageKeyOf(b);
    capacityUnit = b.kind === 'R' ? 'residents' : 'jobs';
    capacity = active ? capacityOf(b.kind, stage) : 0;
  } else {
    const spec = placeableSpec(b.kind);
    upkeep = spec.upkeep;
    if (spec.class === 'utility') {
      const resource = b.kind === 'power_plant' ? 'power' : 'water';
      const i = idx(world, b.x, b.y);
      output = { resource, capacity: spec.capacity, working: active && world[resource][i] === 1 };
    }
  }
  return {
    id: b.id,
    kind: b.kind,
    class: cls,
    level: b.level,
    w: b.w,
    h: b.h,
    stage,
    state: b.state,
    capacity,
    capacityUnit,
    output,
    upkeep,
    status: isParkBuilding(b) ? parkStatus(state, b) : null,
    powerUse: consumptionOf(b, 'power'),
    waterUse: consumptionOf(b, 'water'),
    ageMonths: Math.max(0, monthIndexOf(state.tick) - monthIndexOf(b.bornAt)),
    readyInDays: b.state === 'construction' ? Math.max(0, b.readyAt - state.tick) : null,
    troubleMonths: b.troubleMonths,
  };
}

/** Details of tile (x, y); `null` outside the map. */
export function describeTile(state: GameState, x: number, y: number): TileDetails | null {
  const { world } = state;
  if (!inBounds(world, x, y)) return null;
  const i = idx(world, x, y);
  const road = world.road[i];
  const building = getBuildingAt(state, x, y);
  return {
    x,
    y,
    zone: zoneKeyOf(world.zone[i] ?? 0),
    road: road === RoadType.Highway ? 'highway' : road === RoadType.Road ? 'road' : null,
    roadConnected: road !== RoadType.None && world.roadNet[i] === HIGHWAY_NET,
    access: world.access[i] === 1,
    tree: (world.tree[i] ?? 0) > 0,
    power: world.power[i] === 1,
    water: world.water[i] === 1,
    pollution: world.pollution[i] ?? 0,
    desirability: world.desirability[i] ?? 0,
    building: building ? describeBuilding(state, building) : null,
    // Only R/C/I lots grow; utilities and civic buildings have no development blockers.
    growth: building && !isZoneKey(building.kind) ? null : describeGrowth(state, x, y),
  };
}
