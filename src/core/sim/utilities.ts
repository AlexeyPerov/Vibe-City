// Power and water (GAME_DESIGN §7, D-06, D-34; proto-3 GAME_DESIGN §14, P3-10; proto-4 GAME_DESIGN §2, P4-01), in SC4
// units: power in MWh and water in m³ a month. Producers are the four power plants and the water tower and pump,
// each giving its catalog `output` × the `output` funding curve (AP-17, AP-37), and the waste-to-energy plant, which
// gives the power its last month's burning earned (`Building.output` MWh, P3-09, AP-16). Consumers draw
// `consumptionOf`: R/C/I by zone and stage (AP-08), civic buildings their catalog SC4 use, × the `power` and `water`
// ordinances (resources.ts).
// - Power goes through the power grids (power-grid.ts, P4-01): lines, buildings and R/C/I zones conduct, roads do
//   not. Each grid shares its own plants' output; short of demand, a rolling blackout of its consumers (BALANCE §14
//   P, AP-24); without a working plant nobody in it gets power.
// - Water still goes along the proto-3 road network connected to the highway until P4-02 lays pipes (P4-D11: the
//   rule not replaced yet, not a bridge): a pump or tower works with power from its grid and road access; short of
//   demand, consumers are served in order of road distance from the nearest producer (ties: building id) while
//   capacity lasts, and everyone after the first one that does not fit goes without — the farthest go dry first.
// Recomputed in full once a month and right after commands that change roads, conductors (zones, lines,
// buildings), a plant's or a department's funding or the power and water ordinances.

import { BALANCE } from '../config/balance.ts';
import { producesFor } from '../config/civic.ts';
import type { ApplyContext } from '../rules/registry.ts';
import { HIGHWAY_NET } from '../rules/roads.ts';
import type { GameState } from '../state.ts';
import type { TileIndex } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { markTileDirty, type DirtySet } from '../world/chunks.ts';
import type { World } from '../world/world.ts';
import { emitNotification } from './notifications.ts';
import { commitGrids, distributePower, joinedGrid, reserveGridCapacity, sourceGrids, unpoweredGrids, type PowerGridFlow } from './power-grid.ts';
import { consumptionFactor, consumptionOf, producerSupply, type Resource, type ResourceFlow } from './resources.ts';
import type { SimSystem } from './tick.ts';

export {
  blackoutMonth,
  blackoutPhase,
  consumptionFactor,
  consumptionOf,
  producedBy,
  producerSupply,
  type Blackout,
  type Resource,
  type ResourceFlow,
} from './resources.ts';

export interface UtilityReport {
  /** The city: sums over the power grids. */
  power: ResourceFlow;
  water: ResourceFlow;
  /** Each power grid (P4-01), by number − 1. */
  grids: PowerGridFlow[];
}

/** Road distance of tiles no producer reaches. */
export const UNREACHED = 0x7fffffff;
const RADIUS = BALANCE.roads.accessRadius;

type Footprint = Pick<Building, 'x' | 'y' | 'w' | 'h'>;

/**
 * Free capacity of `resource` for a building at `at`, as of the last recompute plus this month's reservations (T08):
 * power — its grid's (`gridSpare`; an empty lot is a conductor, so it has a grid), water — the road network's.
 */
export function spareCapacity(state: GameState, resource: Resource, at: Pick<Building, 'x' | 'y'> & Partial<Pick<Building, 'w' | 'h'>>): number {
  if (resource === 'power') {
    const { supply, demand } = joinedGrid(state, sourceGrids(state, { w: 1, h: 1, ...at }));
    return supply > 0 ? Math.max(0, supply - demand) : 0;
  }
  return Math.max(0, state.stats.waterSupply - state.stats.waterDemand);
}

/**
 * Books `amount` more consumption of `resource` by a building at `at` until the next recompute, e.g. an upgrade in
 * the middle of a month (T08), so several upgrades in one month cannot take the same spare capacity twice. Power is
 * booked in the building's grid.
 */
export function reserveCapacity(state: GameState, resource: Resource, amount: number, at: Pick<Building, 'x' | 'y'> & Partial<Pick<Building, 'w' | 'h'>>): void {
  if (resource === 'power') reserveGridCapacity(state, sourceGrids(state, { w: 1, h: 1, ...at })[0] ?? 0, amount);
  else state.stats.waterDemand += amount;
}

/**
 * Whether a building gets `resource` as of the last recompute: its anchor tile in the layer. A
 * consumer's footprint shows whether it is served (D-34), so an active service facility without power
 * or water reads 0 here (P2-04); a building that draws nothing reads whether its network has some to spare.
 */
export function hasResource(world: World, b: Pick<Building, 'x' | 'y'>, resource: Resource): boolean {
  return world[resource][b.y * world.width + b.x] === 1;
}

/**
 * Whether a footprint tile touches the water network of proto-3 (a road connected to the highway within the access
 * radius). Water only, until P4-02 lays pipes: power has its grids (power-grid.ts).
 */
export function inWaterNetwork(world: World, b: Footprint): boolean {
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

/** By position in `state.buildings`: 1 when a footprint tile touches the water network (proto-3 roads). */
function networkFlags(state: GameState): Uint8Array {
  const { buildings, world } = state;
  const flags = new Uint8Array(buildings.length);
  for (let k = 0; k < buildings.length; k++) flags[k] = inWaterNetwork(world, buildings[k]!) ? 1 : 0;
  return flags;
}

/**
 * Serves the water network's consumers from `producers` (proto-3 rule until P4-02). While supply covers demand
 * everyone is served; short of it, by road distance from the nearest producer (GAME_DESIGN §7, items 2–3).
 */
function distributeWater(state: GameState, producers: readonly Building[], inNet: Uint8Array): Distribution {
  const { world, buildings } = state;
  let supply = 0;
  for (const p of producers) supply += producerSupply(state, p, 'water');
  const factor = consumptionFactor(state, 'water');
  // Consumers as positions in `buildings` (id order) with their use.
  let consumers: number[] = [];
  const use = new Float64Array(buildings.length);
  let demand = 0;
  for (let k = 0; k < buildings.length; k++) {
    if (inNet[k] === 0) continue;
    const u = consumptionOf(buildings[k]!, 'water', factor);
    if (u === 0) continue;
    consumers.push(k);
    use[k] = u;
    demand += u;
  }

  const served = new Int8Array(buildings.length).fill(-1);
  let count = 0;
  let firstUnserved: TileIndex | null = null;
  const tileOf = (k: number): TileIndex => buildings[k]!.y * world.width + buildings[k]!.x;
  if (demand <= supply) {
    for (const k of consumers) served[k] = 1;
    count = consumers.length;
  } else {
    const dist = new Float64Array(buildings.length).fill(UNREACHED);
    if (producers.length > 0) {
      const tileDist = tileDistances(world, roadDistances(world, producers));
      for (const k of consumers) dist[k] = footprintDistance(world, buildings[k]!, tileDist);
    }
    // Buildings are kept in id order, and the sort is stable, but the id tie-break says it outright.
    consumers = consumers.sort((p, q) => dist[p]! - dist[q]! || buildings[p]!.id - buildings[q]!.id);
    let left = supply;
    for (const k of consumers) {
      const u = use[k]!;
      const ok = firstUnserved === null && u <= left;
      served[k] = ok ? 1 : 0;
      if (ok) {
        left -= u;
        count += 1;
      } else {
        firstUnserved ??= tileOf(k);
      }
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
    blackout: null,
  };
  return { flow, served };
}

/**
 * The water layer: consumers show whether they are served, producers whether they work, everything else in the
 * network (empty lots, roads, buildings that draw none of it — a stage-1 R/C/I needs and draws no water) shows 1
 * while spare capacity is left (GAME_DESIGN §7, item 4). A building's value covers its whole footprint. `working`:
 * producers that work, by position.
 */
function waterLayer(state: GameState, d: Distribution, working: Uint8Array, inNet: Uint8Array): Uint8Array {
  const { world, buildings } = state;
  const { width, accessNet } = world;
  const layer = new Uint8Array(accessNet.length);
  const reach = d.flow.spare > 0 ? 1 : 0;
  if (reach) for (let i = 0; i < layer.length; i++) if (accessNet[i] === HIGHWAY_NET) layer[i] = 1;
  for (let k = 0; k < buildings.length; k++) {
    const b = buildings[k]!;
    const served = d.served[k]!;
    let value: number;
    if (producesFor(b.kind) === 'water') value = working[k]!;
    else if (served !== -1) value = served;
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
 * Recomputes the `power` and `water` layers, `stats.power*`/`water*` and `stats.powerGrids` from scratch. Tiles
 * whose value changed are marked on the `overlays` channel of `dirty`.
 */
export function recomputeUtilities(state: GameState, dirty?: DirtySet): UtilityReport {
  const { world, stats, buildings } = state;
  const power = distributePower(state);
  // A water building is a power consumer of its grid: it pumps while it gets power, on the road network.
  const inNet = networkFlags(state);
  const pumpWorks = new Uint8Array(buildings.length);
  const pumps: Building[] = [];
  for (let k = 0; k < buildings.length; k++) {
    const b = buildings[k]!;
    if (producesFor(b.kind) === 'water' && power.served[k] === 1 && inNet[k] && producerSupply(state, b, 'water') > 0) {
      pumps.push(b);
      pumpWorks[k] = 1;
    }
  }
  const water = distributeWater(state, pumps, inNet);

  commitLayer(world, world.power, power.layer, dirty);
  commitLayer(world, world.water, waterLayer(state, water, pumpWorks, inNet), dirty);

  commitGrids(state, power);
  stats.waterSupply = water.flow.supply;
  stats.waterDemand = water.flow.demand;
  return { power: power.total, water: water.flow, grids: power.grids };
}

/**
 * The monthly step (ARCHITECTURE §5, step 2): recompute for the coming month, then the events of a shortage
 * (GAME_DESIGN §11, P3-10, P4-01), each with the first consumer left out as its tile and on the notification
 * cooldown: grids short of power with a working plant — `rolling_blackout` (their supply, demand, the dark buildings
 * and what they would draw, how many grids); grids with consumers and no working plant — `power_shortage` (their
 * demand, consumers and count); water short — `water_shortage`.
 */
export function utilitiesMonthly(state: GameState, ctx: ApplyContext): void {
  const report = recomputeUtilities(state, ctx.changes.dirty);
  const round = (n: number): number => Math.round(n);
  const dark = report.grids.filter((g) => g.blackout !== null);
  if (dark.length > 0) {
    const sum = (f: (g: PowerGridFlow) => number): number => dark.reduce((n, g) => n + f(g), 0);
    const first = dark[0]!.firstUnserved;
    emitNotification(
      state,
      ctx,
      'rolling_blackout',
      { supply: round(sum((g) => g.supply)), demand: round(sum((g) => g.demand)), buildings: sum((g) => g.blackout!.dark), cut: round(sum((g) => g.blackout!.cut)), grids: dark.length },
      first === null ? {} : { tile: first },
    );
  }
  const unpowered = unpoweredGrids(report.grids);
  if (unpowered.length > 0) {
    const first = unpowered[0]!.firstUnserved;
    const demand = unpowered.reduce((n, g) => n + g.demand, 0);
    const buildings = unpowered.reduce((n, g) => n + g.consumers, 0);
    emitNotification(state, ctx, 'power_shortage', { demand: round(demand), buildings, grids: unpowered.length }, first === null ? {} : { tile: first });
  }
  const { water } = report;
  if (water.demand > water.supply) {
    emitNotification(state, ctx, 'water_shortage', { supply: round(water.supply), demand: round(water.demand) }, water.firstUnserved === null ? {} : { tile: water.firstUnserved });
  }
}

export const utilitiesSystem: SimSystem = { name: 'utilities', monthly: utilitiesMonthly };
