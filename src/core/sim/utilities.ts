// Power and water (GAME_DESIGN §7, D-06, D-34). Working utilities feed the one network of roads
// connected to the highway; consumers are served in order of distance from the nearest producer
// (ties: building id) while capacity lasts, and everyone after the first one that does not fit goes
// without. Power is distributed first: a water pump is a power consumer and pumps only when powered.
// Recomputed in full once a month and right after commands that change roads or buildings.

import { BALANCE } from '../config/balance.ts';
import type { ApplyContext } from '../rules/registry.ts';
import { HIGHWAY_NET } from '../rules/roads.ts';
import type { GameState } from '../state.ts';
import { isUtilityKind, type TileIndex, type UtilityKind } from '../types.ts';
import { stageKeyOf, type Building } from '../world/buildings.ts';
import { markTileDirty, type DirtySet } from '../world/chunks.ts';
import type { World } from '../world/world.ts';
import { emitNotification } from './notifications.ts';
import type { SimSystem } from './tick.ts';

export type Resource = 'power' | 'water';

/** Distribution of one resource over the network. */
export interface ResourceFlow {
  /** Capacity of the working producers. */
  supply: number;
  /** Consumption of every consumer in the network (served or not). */
  demand: number;
  /** max(0, supply − demand): what upgrades may still take (T08). */
  spare: number;
  /** Producers that work (have access; pumps also need power). */
  producers: number;
  /** Consumers in the network and how many of them are served. */
  consumers: number;
  served: number;
  /** Top-left tile of the nearest consumer left without the resource (camera focus), if any. */
  firstUnserved: TileIndex | null;
}

export interface UtilityReport {
  power: ResourceFlow;
  water: ResourceFlow;
}

/** Road distance of tiles no producer reaches. */
export const UNREACHED = 0x7fffffff;
const RADIUS = BALANCE.roads.accessRadius;

/**
 * What an `active` building draws of `resource` (0: not a consumer). R/C/I follow the stage tables
 * (power from stage 2, water from stage 3); a pump draws power; construction and abandoned buildings
 * draw nothing. Pass a modified copy (`{ ...b, level: 2 }`) to price an upgrade (T08).
 */
export function consumptionOf(b: Pick<Building, 'kind' | 'level' | 'w' | 'h' | 'state'>, resource: Resource): number {
  if (b.state !== 'active') return 0;
  if (isUtilityKind(b.kind)) return resource === 'power' ? BALANCE.utilities[b.kind].powerUse : 0;
  return BALANCE.buildings[resource][b.kind][stageKeyOf(b)];
}

/** Free capacity of the network for `resource`, as of the last recompute plus reservations (T08). */
export function spareCapacity(state: GameState, resource: Resource): number {
  const { stats } = state;
  return resource === 'power'
    ? Math.max(0, stats.powerSupply - stats.powerDemand)
    : Math.max(0, stats.waterSupply - stats.waterDemand);
}

/**
 * Books `amount` more consumption until the next recompute, e.g. an upgrade in the middle of a month
 * (T08), so several upgrades in one month cannot take the same spare capacity twice.
 */
export function reserveCapacity(state: GameState, resource: Resource, amount: number): void {
  if (resource === 'power') state.stats.powerDemand += amount;
  else state.stats.waterDemand += amount;
}

/** Whether a footprint tile touches the network (a road connected to the highway within the access radius). */
export function inNetwork(world: World, b: Pick<Building, 'x' | 'y' | 'w' | 'h'>): boolean {
  for (let y = b.y; y < b.y + b.h; y++) {
    for (let x = b.x; x < b.x + b.w; x++) {
      if (world.accessNet[y * world.width + x] === HIGHWAY_NET) return true;
    }
  }
  return false;
}

/**
 * Calls `visit(j, offset)` for every road tile `j` of the network within the access radius of the
 * footprint; `offset` is its Manhattan distance from the footprint (1..radius).
 */
function forEachAccessRoad(world: World, b: Building, visit: (j: TileIndex, offset: number) => void): void {
  const { width, height, road, roadNet } = world;
  const right = b.x + b.w - 1;
  const bottom = b.y + b.h - 1;
  for (let y = Math.max(0, b.y - RADIUS); y <= Math.min(height - 1, bottom + RADIUS); y++) {
    const dy = y < b.y ? b.y - y : y > bottom ? y - bottom : 0;
    for (let x = Math.max(0, b.x - RADIUS); x <= Math.min(width - 1, right + RADIUS); x++) {
      const offset = dy + (x < b.x ? b.x - x : x > right ? x - right : 0);
      const j = y * width + x;
      if (offset <= RADIUS && road[j] !== 0 && roadNet[j] === HIGHWAY_NET) visit(j, offset);
    }
  }
}

/**
 * Distances along roads of the network from the producers: a producer enters the roads within its
 * access radius at their offset, then every road step costs 1. A BFS by levels (seeds join at the
 * level of their offset); tiles that are not reached roads stay `UNREACHED`.
 */
export function roadDistances(world: World, producers: readonly Building[]): Int32Array {
  const { width, road, roadNet } = world;
  const size = road.length;
  const dist = new Int32Array(size).fill(UNREACHED);
  if (producers.length === 0) return dist;
  const levels: TileIndex[][] = Array.from({ length: RADIUS + 1 }, () => []);
  for (const b of producers) {
    forEachAccessRoad(world, b, (j, offset) => {
      if (offset >= (dist[j] ?? UNREACHED)) return;
      dist[j] = offset;
      levels[offset]?.push(j);
    });
  }
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  const relax = (n: TileIndex, d: number): void => {
    if (road[n] === 0 || roadNet[n] !== HIGHWAY_NET || (dist[n] ?? 0) <= d) return;
    dist[n] = d;
    queue[tail++] = n;
  };
  for (let level = 0; head < tail || level <= RADIUS; level++) {
    // Seeds whose offset is this level, unless a shorter way through the roads got there first.
    for (const j of levels[level] ?? []) if (dist[j] === level) queue[tail++] = j;
    while (head < tail && dist[queue[head] ?? 0] === level) {
      const i = queue[head++] ?? 0;
      const x = i % width;
      if (i >= width) relax(i - width, level + 1);
      if (x < width - 1) relax(i + 1, level + 1);
      if (i + width < size) relax(i + width, level + 1);
      if (x > 0) relax(i - 1, level + 1);
    }
  }
  return dist;
}

/** Distance of a building from the nearest producer through its best access road; `UNREACHED` if none. */
export function distanceOf(world: World, b: Building, dist: Int32Array): number {
  let best = UNREACHED;
  forEachAccessRoad(world, b, (j, offset) => {
    const d = dist[j] ?? UNREACHED;
    if (d !== UNREACHED && d + offset < best) best = d + offset;
  });
  return best;
}

interface Distribution {
  flow: ResourceFlow;
  /** Consumers in the network → whether they are served. */
  served: Map<number, boolean>;
}

/**
 * Serves the network's consumers of `resource` from `producers` (GAME_DESIGN §7, items 2–3). The
 * order only matters in a shortage: when supply covers demand everyone is served, and the distances
 * are not computed at all.
 */
function distribute(state: GameState, resource: Resource, producers: readonly Building[]): Distribution {
  const { world } = state;
  let supply = 0;
  for (const p of producers) supply += isUtilityKind(p.kind) ? BALANCE.utilities[p.kind].capacity : 0;
  const consumers: { b: Building; dist: number; use: number }[] = [];
  let demand = 0;
  for (const b of state.buildings) {
    const use = consumptionOf(b, resource);
    if (use === 0 || !inNetwork(world, b)) continue;
    consumers.push({ b, dist: UNREACHED, use });
    demand += use;
  }
  if (demand > supply) {
    if (producers.length > 0) {
      const dist = roadDistances(world, producers);
      for (const c of consumers) c.dist = distanceOf(world, c.b, dist);
    }
    // Buildings are kept in id order, and the sort is stable, but the id tie-break says it outright.
    consumers.sort((p, q) => p.dist - q.dist || p.b.id - q.b.id);
  }

  const served = new Map<number, boolean>();
  let left = supply;
  let firstUnserved: TileIndex | null = null;
  let count = 0;
  for (const c of consumers) {
    const ok = firstUnserved === null && c.use <= left;
    served.set(c.b.id, ok);
    if (ok) {
      left -= c.use;
      count += 1;
    } else {
      firstUnserved ??= c.b.y * world.width + c.b.x;
    }
  }
  const flow: ResourceFlow = {
    supply,
    demand,
    spare: Math.max(0, supply - demand),
    producers: producers.length,
    consumers: consumers.length,
    served: count,
    firstUnserved,
  };
  return { flow, served };
}

/**
 * The layer of one resource: consumers show whether they are served, producers whether they work,
 * everything else in the network (empty lots, stage 1, roads) shows 1 while spare capacity is left
 * (GAME_DESIGN §7, item 4). A building's value covers its whole footprint.
 */
function buildLayer(state: GameState, d: Distribution, producerKind: UtilityKind, working: ReadonlySet<number>): Uint8Array {
  const { world } = state;
  const { width, accessNet } = world;
  const layer = new Uint8Array(accessNet.length);
  const reach = d.flow.spare > 0 ? 1 : 0;
  if (reach) for (let i = 0; i < layer.length; i++) if (accessNet[i] === HIGHWAY_NET) layer[i] = 1;
  for (const b of state.buildings) {
    const served = d.served.get(b.id);
    let value: number;
    if (b.kind === producerKind) value = working.has(b.id) ? 1 : 0;
    else if (served !== undefined) value = served ? 1 : 0;
    else if (b.w === 1 && b.h === 1) continue; // the tile already shows the network
    else value = reach && inNetwork(world, b) ? 1 : 0;
    for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) layer[y * width + x] = value;
  }
  return layer;
}

function commitLayer(world: World, layer: Uint8Array, next: Uint8Array, dirty: DirtySet | undefined): void {
  for (let i = 0; i < layer.length; i++) {
    if (layer[i] === next[i]) continue;
    layer[i] = next[i] ?? 0;
    if (dirty) markTileDirty(dirty, world, 'overlays', i);
  }
}

/**
 * Recomputes the `power` and `water` layers and `stats.power*`/`water*` from scratch. Tiles whose
 * value changed are marked on the `overlays` channel of `dirty`.
 */
export function recomputeUtilities(state: GameState, dirty?: DirtySet): UtilityReport {
  const { world, stats } = state;
  const plants = state.buildings.filter((b) => b.kind === 'power_plant' && b.state === 'active' && inNetwork(world, b));
  const power = distribute(state, 'power', plants);
  // A pump is a power consumer: it is in the network and served exactly when it has power.
  const pumps = state.buildings.filter((b) => b.kind === 'water_pump' && power.served.get(b.id) === true);
  const water = distribute(state, 'water', pumps);

  commitLayer(world, world.power, buildLayer(state, power, 'power_plant', new Set(plants.map((b) => b.id))), dirty);
  commitLayer(world, world.water, buildLayer(state, water, 'water_pump', new Set(pumps.map((b) => b.id))), dirty);

  stats.powerSupply = power.flow.supply;
  stats.powerDemand = power.flow.demand;
  stats.waterSupply = water.flow.supply;
  stats.waterDemand = water.flow.demand;
  return { power: power.flow, water: water.flow };
}

/** The monthly step (ARCHITECTURE §5, 3.1): recompute, then warn about shortages (GAME_DESIGN §11). */
export function utilitiesMonthly(state: GameState, ctx: ApplyContext): void {
  const report = recomputeUtilities(state, ctx.changes.dirty);
  for (const [resource, key] of [['power', 'power_shortage'], ['water', 'water_shortage']] as const) {
    const { supply, demand, firstUnserved } = report[resource];
    if (demand <= supply) continue;
    emitNotification(state, ctx, key, { supply, demand }, firstUnserved === null ? {} : { tile: firstUnserved });
  }
}

export const utilitiesSystem: SimSystem = { name: 'utilities', monthly: utilitiesMonthly };
