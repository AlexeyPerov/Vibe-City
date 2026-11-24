// Power and water (GAME_DESIGN §7, D-06, D-34). Working utilities feed the one network of roads
// connected to the highway; consumers are served in order of distance from the nearest producer
// (ties: building id) while capacity lasts, and everyone after the first one that does not fit goes
// without. Power is distributed first: a water tower or pump is a power consumer and pumps only when
// powered. Producers are the proto-3 power plants and water buildings (`producesFor`, catalog), each
// giving its catalog `capacity` in network units (the proto-3 bridge until P3-10), and the waste-to-energy plant,
// which gives the power its last month's burning earned (`Building.output` MWh, P3-09) in the same units.
// Recomputed in full once a month and right after commands that change roads or buildings.

import { BALANCE } from '../config/balance.ts';
import type { ApplyContext } from '../rules/registry.ts';
import { HIGHWAY_NET } from '../rules/roads.ts';
import type { GameState } from '../state.ts';
import { burnsWaste, catalogSpec, placeableSpec, producesFor } from '../config/civic.ts';
import { isZoneKey, type TileIndex } from '../types.ts';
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

/** What a building produces for the networks: a utility its resource, the waste-to-energy plant power (P3-09). */
export function producedBy(b: Pick<Building, 'kind'>): Resource | null {
  return producesFor(b.kind) ?? (burnsWaste(b.kind) ? 'power' : null);
}

/**
 * What a working producer gives the network of `resource`, in network units: a utility its catalog capacity
 * (bridge until P3-10); the waste-to-energy plant its `output` MWh of this month (what it burnt last month,
 * AP-16) through the same MWh bridge.
 */
export function producerSupply(b: Pick<Building, 'kind' | 'output'>, resource: Resource): number {
  if (producedBy(b) !== resource) return 0;
  if (burnsWaste(b.kind)) return Math.round(b.output * BALANCE.bridge.powerUnitsPerMWh);
  return catalogSpec(b.kind)?.capacity ?? 0;
}

/** Road distance of tiles no producer reaches. */
export const UNREACHED = 0x7fffffff;
const RADIUS = BALANCE.roads.accessRadius;

/**
 * What an `active` building draws of `resource` (0: not a consumer). R/C/I follow the stage tables
 * (power from stage 2, water from stage 3); utilities and civic buildings draw what the catalog says
 * (a pump draws power); construction and abandoned buildings draw nothing. Pass a modified copy
 * (`{ ...b, level: 2 }`) to price an upgrade (T08).
 */
export function consumptionOf(b: Pick<Building, 'kind' | 'level' | 'w' | 'h' | 'state'>, resource: Resource): number {
  if (b.state !== 'active') return 0;
  if (isZoneKey(b.kind)) return BALANCE.buildings[resource][b.kind][stageKeyOf(b)];
  const spec = placeableSpec(b.kind);
  return resource === 'power' ? spec.powerUse : spec.waterUse;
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

/**
 * Whether a building gets `resource` as of the last recompute: its anchor tile in the layer. A
 * consumer's footprint shows whether it is served (D-34), so an active service facility without power
 * or water reads 0 here (P2-04); a building that draws nothing reads whether the network reaches it.
 */
export function hasResource(world: World, b: Pick<Building, 'x' | 'y'>, resource: Resource): boolean {
  return world[resource][b.y * world.width + b.x] === 1;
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

/**
 * Per tile: the best `dist[j] + |j − tile|` over reached roads `j` within the access radius
 * (Manhattan), `UNREACHED` where none. Every reached road stamps its diamond once, so a whole
 * shortage costs O(roads · r²) instead of O(buildings · (footprint + 2r)²) (T19).
 */
export function tileDistances(world: World, dist: Int32Array): Int32Array {
  const { width, height } = world;
  const out = new Int32Array(dist.length).fill(UNREACHED);
  for (let j = 0; j < dist.length; j++) {
    const d = dist[j] ?? UNREACHED;
    if (d === UNREACHED) continue;
    const jx = j % width;
    const jy = (j - jx) / width;
    for (let y = Math.max(0, jy - RADIUS); y <= Math.min(height - 1, jy + RADIUS); y++) {
      const dy = y < jy ? jy - y : y - jy;
      const span = RADIUS - dy;
      const row = y * width;
      for (let x = Math.max(0, jx - span); x <= Math.min(width - 1, jx + span); x++) {
        const v = d + dy + (x < jx ? jx - x : x - jx);
        if (v < (out[row + x] ?? UNREACHED)) out[row + x] = v;
      }
    }
  }
  return out;
}

/**
 * `distanceOf` through `tileDistances`: the best over the footprint tiles. The same number — a road
 * within the radius of the footprint is within the radius of its nearest footprint tile, at the
 * same offset.
 */
export function footprintDistance(world: World, b: Pick<Building, 'x' | 'y' | 'w' | 'h'>, tileDist: Int32Array): number {
  let best = UNREACHED;
  for (let y = b.y; y < b.y + b.h; y++) {
    for (let x = b.x; x < b.x + b.w; x++) {
      const v = tileDist[y * world.width + x] ?? UNREACHED;
      if (v < best) best = v;
    }
  }
  return best;
}

interface Distribution {
  flow: ResourceFlow;
  /**
   * By position in `state.buildings`: −1 not a consumer in the network, 0 left without, 1 served.
   * Typed arrays by position instead of maps by id keep a recompute of a 128×128 city under ~1 ms (T19).
   */
  served: Int8Array;
}

/** By position in `state.buildings`: 1 when a footprint tile touches the network. */
function networkFlags(state: GameState): Uint8Array {
  const { buildings, world } = state;
  const flags = new Uint8Array(buildings.length);
  for (let k = 0; k < buildings.length; k++) flags[k] = inNetwork(world, buildings[k]!) ? 1 : 0;
  return flags;
}

/**
 * Serves the network's consumers of `resource` from `producers` (GAME_DESIGN §7, items 2–3). The
 * order only matters in a shortage: when supply covers demand everyone is served, and the distances
 * are not computed at all.
 */
function distribute(state: GameState, resource: Resource, producers: readonly Building[], inNet: Uint8Array): Distribution {
  const { world, buildings } = state;
  let supply = 0;
  for (const p of producers) supply += producerSupply(p, resource);
  // Consumers as positions in `buildings` (id order) with their use.
  let consumers: number[] = [];
  const use = new Float64Array(buildings.length);
  let demand = 0;
  for (let k = 0; k < buildings.length; k++) {
    if (inNet[k] === 0) continue;
    const u = consumptionOf(buildings[k]!, resource);
    if (u === 0) continue;
    consumers.push(k);
    use[k] = u;
    demand += u;
  }
  if (demand > supply) {
    const dist = new Float64Array(buildings.length).fill(UNREACHED);
    if (producers.length > 0) {
      const tileDist = tileDistances(world, roadDistances(world, producers));
      for (const k of consumers) dist[k] = footprintDistance(world, buildings[k]!, tileDist);
    }
    // Buildings are kept in id order, and the sort is stable, but the id tie-break says it outright.
    consumers = consumers.sort((p, q) => dist[p]! - dist[q]! || buildings[p]!.id - buildings[q]!.id);
  }

  const served = new Int8Array(buildings.length).fill(-1);
  let left = supply;
  let firstUnserved: TileIndex | null = null;
  let count = 0;
  for (const k of consumers) {
    const u = use[k]!;
    const ok = firstUnserved === null && u <= left;
    served[k] = ok ? 1 : 0;
    if (ok) {
      left -= u;
      count += 1;
    } else {
      const b = buildings[k]!;
      firstUnserved ??= b.y * world.width + b.x;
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
 * everything else in the network (empty lots, roads) shows 1 while spare capacity is left (GAME_DESIGN §7,
 * item 4). An R/C/I building that draws none of it (stage 1 power, stage 1–2 water: proto-2's tables until
 * P3-10, AP-08) shows 1 while a working producer feeds its network, spare or not: proto-3 needs power from
 * stage 1 and water from stage 2 (P3-08), and a network at its capacity must not cut off the buildings that
 * take nothing from it — only new lots wait for spare capacity. A building's value covers its whole footprint.
 * `working`: producers that work, by position.
 */
function buildLayer(state: GameState, d: Distribution, resource: Resource, working: Uint8Array, inNet: Uint8Array): Uint8Array {
  const { world, buildings } = state;
  const { width, accessNet } = world;
  const layer = new Uint8Array(accessNet.length);
  const reach = d.flow.spare > 0 ? 1 : 0;
  const fed = d.flow.producers > 0 ? 1 : 0;
  if (reach) for (let i = 0; i < layer.length; i++) if (accessNet[i] === HIGHWAY_NET) layer[i] = 1;
  for (let k = 0; k < buildings.length; k++) {
    const b = buildings[k]!;
    const served = d.served[k]!;
    let value: number;
    if (producedBy(b) === resource) value = working[k]!;
    else if (served !== -1) value = served;
    else if (isZoneKey(b.kind)) value = fed && inNet[k] ? 1 : 0;
    else if (b.w === 1 && b.h === 1) continue; // the tile already shows the network
    else value = reach && inNet[k] ? 1 : 0;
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
  const { world, stats, buildings } = state;
  const inNet = networkFlags(state);
  const plantWorks = new Uint8Array(buildings.length);
  const plants: Building[] = [];
  for (let k = 0; k < buildings.length; k++) {
    const b = buildings[k]!;
    if (producedBy(b) !== 'power' || b.state !== 'active' || !inNet[k]) continue;
    // A waste-to-energy plant feeds the network only while it has power from last month's burning.
    if (burnsWaste(b.kind) && producerSupply(b, 'power') === 0) continue;
    plants.push(b);
    plantWorks[k] = 1;
  }
  const power = distribute(state, 'power', plants, inNet);
  // A water building is a power consumer: it is in the network and served exactly when it has power.
  const pumpWorks = new Uint8Array(buildings.length);
  const pumps: Building[] = [];
  for (let k = 0; k < buildings.length; k++) {
    if (producesFor(buildings[k]!.kind) === 'water' && power.served[k] === 1) {
      pumps.push(buildings[k]!);
      pumpWorks[k] = 1;
    }
  }
  const water = distribute(state, 'water', pumps, inNet);

  commitLayer(world, world.power, buildLayer(state, power, 'power', plantWorks, inNet), dirty);
  commitLayer(world, world.water, buildLayer(state, water, 'water', pumpWorks, inNet), dirty);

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
