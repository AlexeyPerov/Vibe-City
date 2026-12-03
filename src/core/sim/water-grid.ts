// Water networks (GAME_DESIGN proto-4 §3, DECISIONS P4-D06; BALANCE §15 P, X31; AP-25, AP-27, AP-28). Water goes only
// through underground pipes. A water network is a 4-connected group of whole pipes together with the water buildings
// (pump, tower) that have a pipe under their footprint or next to it by side; a water building without a pipe is a
// network of its own. A network waters every tile within 6 (Chebyshev, AP-25) of its pipes and of its water
// buildings' footprints; a building gets water when any footprint tile is watered ("touches the edge — all is
// watered", P). Nothing else carries water: not zones, buildings or roads. A tile watered by several networks takes
// the nearest, the lower number on a tie (AP-28).
//
// A network works when one of its producers works (finished, road access, power from its grid, output after the
// water department's funding — `producerSupply`). Short of demand, the radius shrinks (AP-27): its consumers stand by
// their distance from its pipes and buildings (0–6), then anchor tile and id; water goes out while it lasts, and the
// first that does not fit and everyone after it go dry — the farthest first.
//
// The networks and the distance field are geometry only (pipes and water buildings), not whether a pump works, so a
// loaded city derives them again exactly. Their supply and demand (with this month's reservations) are saved in
// `stats.waterGrids`, by network number − 1, like the power grids.

import { BALANCE } from '../config/balance.ts';
import { producesFor } from '../config/civic.ts';
import type { GameState, PowerGridStats } from '../state.ts';
import type { TileIndex } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { PipeCode, type World } from '../world/world.ts';
import { dilate } from './power-grid.ts';
import { consumptionFactor, consumptionOf, producerSupply, type ResourceFlow } from './resources.ts';
import { pumpPolluted, waterPollutionField } from './water-pollution.ts';

/** How far a network waters from its pipes and water buildings (BALANCE §15 P, X31 → 6; Chebyshev, AP-25). */
export const WATER_REACH = BALANCE.networks.pipe.reach;
/** Distance of a tile no network reaches. */
export const UNWATERED = 127;

type Footprint = Pick<Building, 'x' | 'y' | 'w' | 'h'>;

/** Values of the derived `water` layer (P4-02), as `PowerCode`: water / reach without it / no network in reach. */
export const WaterCode = { None: 0, On: 1, Short: 2 } as const;

/** The geometry of the water networks. */
export interface WaterField {
  /** Networks, 1..count. */
  count: number;
  /** Per tile: the network that waters it (nearest, AP-28), 0 for none. */
  network: Int32Array;
  /** Per tile: its distance from that network's pipes and buildings (0..6), `UNWATERED` for none. */
  dist: Int8Array;
  /** By position in `state.buildings`: the network of a water building (producer), 0 for any other building. */
  producerNetwork: Int32Array;
}

function isWaterProducer(b: Pick<Building, 'kind'>): boolean {
  return producesFor(b.kind) === 'water';
}

/**
 * The water networks of `state` (geometry only): 4-connected whole pipes joined with the water buildings that touch
 * them (a pipe under the footprint or beside it by side), numbered by their first tile row by row; then the
 * distance of every tile from the nearest network's pipes and buildings, up to `WATER_REACH`, the lower number on a
 * tie.
 */
export function waterField(state: GameState): WaterField {
  const { world, buildings } = state;
  const { width, height } = world;
  const size = width * height;
  // Union-find over tiles: pipe tiles and producer footprints are the elements.
  const parent = new Int32Array(size).fill(-1);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      const up = parent[parent[i]!]!;
      parent[i] = up;
      i = up;
    }
    return i;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (ra < rb) parent[rb] = ra;
    else parent[ra] = rb;
  };
  const pipe = (i: number): boolean => world.pipe[i] === PipeCode.Pipe;
  for (let i = 0; i < size; i++) if (pipe(i)) parent[i] = i;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!pipe(i)) continue;
      if (x + 1 < width && pipe(i + 1)) union(i, i + 1);
      if (y + 1 < height && pipe(i + width)) union(i, i + width);
    }
  }
  const producers: number[] = [];
  for (let k = 0; k < buildings.length; k++) {
    const b = buildings[k]!;
    if (!isWaterProducer(b)) continue;
    producers.push(k);
    const anchor = b.y * width + b.x;
    for (let y = b.y; y < b.y + b.h; y++) {
      for (let x = b.x; x < b.x + b.w; x++) {
        const i = y * width + x;
        if (parent[i]! < 0) parent[i] = i;
        union(anchor, i);
      }
    }
    // Pipes beside the footprint by side (not its corners).
    const touch = (x: number, y: number): void => {
      if (x < 0 || y < 0 || x >= width || y >= height) return;
      const j = y * width + x;
      if (pipe(j)) union(anchor, j);
    };
    for (let x = b.x; x < b.x + b.w; x++) {
      touch(x, b.y - 1);
      touch(x, b.y + b.h);
    }
    for (let y = b.y; y < b.y + b.h; y++) {
      touch(b.x - 1, y);
      touch(b.x + b.w, y);
    }
  }
  // Numbers by first tile.
  const byRoot = new Int32Array(size);
  const source = new Int32Array(size);
  let count = 0;
  for (let i = 0; i < size; i++) {
    if (parent[i]! < 0) continue;
    const root = find(i);
    if (byRoot[root] === 0) byRoot[root] = ++count;
    source[i] = byRoot[root]!;
  }
  const producerNetwork = new Int32Array(buildings.length);
  for (const k of producers) {
    const b = buildings[k]!;
    producerNetwork[k] = source[b.y * width + b.x]!;
  }

  // Distance by Chebyshev rings from the sources, the lower network on a tie.
  const network = new Int32Array(size);
  const dist = new Int8Array(size).fill(UNWATERED);
  let frontier: number[] = [];
  for (let i = 0; i < size; i++) {
    if (source[i] === 0) continue;
    network[i] = source[i]!;
    dist[i] = 0;
    frontier.push(i);
  }
  for (let d = 1; d <= WATER_REACH && frontier.length > 0; d++) {
    const next: number[] = [];
    for (const i of frontier) {
      const x = i % width;
      const y = (i - x) / width;
      const g = network[i]!;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width || (dx === 0 && dy === 0)) continue;
          const j = ny * width + nx;
          if (dist[j] === UNWATERED) {
            dist[j] = d;
            network[j] = g;
            next.push(j);
          } else if (dist[j] === d && g < network[j]!) {
            network[j] = g;
          }
        }
      }
    }
    frontier = next;
  }
  return { count, network, dist, producerNetwork };
}

/** The labels of `stats.waterGrids` they were computed for; a loaded or cloned state derives them again. */
const fieldCache = new WeakMap<readonly PowerGridStats[], WaterField>();

/** The water field `state.stats.waterGrids` describes. */
export function waterFieldOf(state: GameState): WaterField {
  const grids = state.stats.waterGrids;
  let field = fieldCache.get(grids);
  if (!field) {
    field = waterField(state);
    fieldCache.set(grids, field);
  }
  return field;
}

/** A footprint's watering: its nearest network and the distance, the best footprint tile (AP-28). */
export function footprintWater(world: World, field: Pick<WaterField, 'network' | 'dist'>, b: Footprint): { network: number; dist: number } {
  let network = 0;
  let dist: number = UNWATERED;
  for (let y = b.y; y < b.y + b.h; y++) {
    for (let x = b.x; x < b.x + b.w; x++) {
      if (x < 0 || y < 0 || x >= world.width || y >= world.height) continue;
      const i = y * world.width + x;
      const d = field.dist[i]!;
      const g = field.network[i]!;
      if (d < dist || (d === dist && g !== 0 && g < network)) {
        dist = d;
        network = g;
      }
    }
  }
  return { network: dist === UNWATERED ? 0 : network, dist };
}

/** The network a building or lot at `at` draws from, 0 for none. */
export function waterNetworkOf(state: GameState, at: Footprint): number {
  return footprintWater(state.world, waterFieldOf(state), at).network;
}

/** Free water of network `n` as of the last recompute plus this month's reservations; 0 for none. */
export function waterSpare(state: GameState, n: number): number {
  const g = state.stats.waterGrids[n - 1];
  return g && g.supply > 0 ? Math.max(0, g.supply - g.demand) : 0;
}

/** Whether network `n` has a working producer (supply as of the last recompute). */
export function waterNetworkWorks(state: GameState, n: number): boolean {
  return (state.stats.waterGrids[n - 1]?.supply ?? 0) > 0;
}

/** Books `amount` m³ more in network `n` until the next recompute (and in the city total). */
export function reserveWater(state: GameState, n: number, amount: number): void {
  const g = state.stats.waterGrids[n - 1];
  if (!g) return;
  g.demand += amount;
  state.stats.waterDemand += amount;
}

/** One water network's distribution. */
export interface WaterNetworkFlow extends ResourceFlow {
  network: number;
  /** Distance at which the water stops short of demand (AP-27): consumers this far or farther may go dry; 7 when none does. */
  radius: number;
}

/** Water over every network. */
export interface WaterDistribution {
  field: WaterField;
  networks: WaterNetworkFlow[];
  total: ResourceFlow;
  /** By position in `state.buildings`: −1 not a consumer, 0 dry, 1 served. */
  served: Int8Array;
  /** By position: 1 for a water building that works. */
  working: Uint8Array;
  /** The next `water` layer (`WaterCode`). */
  layer: Uint8Array;
}

/** Any footprint tile has road access (a road connected to the highway within the radius). */
function hasAccess(world: World, b: Footprint): boolean {
  for (let y = b.y; y < b.y + b.h; y++) {
    for (let x = b.x; x < b.x + b.w; x++) if (world.access[y * world.width + x] === 1) return true;
  }
  return false;
}

/**
 * Distributes water network by network (GAME_DESIGN proto-4 §3). `powered`: by position, whether a building gets
 * power (a pump or tower pumps only then); `pollution`: the water pollution field (P4-04) — a pump or tower with more
 * than 512 under it pumps nothing. Pure: the caller commits the layer and the stats. `field`: the networks' geometry
 * as it is (computed by default; a caller that knows no pipe or water building moved passes `waterFieldOf`).
 */
export function distributeWater(
  state: GameState,
  powered: Int8Array,
  pollution: Float64Array = waterPollutionField(state),
  field: WaterField = waterField(state),
): WaterDistribution {
  const { world, buildings } = state;
  const { width, height } = world;
  const { count, network, dist, producerNetwork } = field;
  const networks: WaterNetworkFlow[] = [];
  for (let n = 1; n <= count; n++) {
    networks.push({ network: n, supply: 0, demand: 0, spare: 0, producers: 0, consumers: 0, served: 0, firstUnserved: null, blackout: null, radius: WATER_REACH + 1 });
  }
  const working = new Uint8Array(buildings.length);
  const factor = consumptionFactor(state, 'water');
  const use = new Float64Array(buildings.length);
  const at = new Int8Array(buildings.length).fill(UNWATERED);
  // Each building's watering and draw, once: the layer below reads them again.
  const nearest = new Int32Array(buildings.length);
  const nearestDist = new Int8Array(buildings.length);
  const draws = new Uint8Array(buildings.length);
  const members: number[][] = Array.from({ length: count }, () => []);
  for (let k = 0; k < buildings.length; k++) {
    const b = buildings[k]!;
    // `footprintWater` inline (no object a building): the nearest network of the footprint, ties the lower number.
    let wn = 0;
    let wd: number = UNWATERED;
    for (let y = b.y; y < b.y + b.h; y++) {
      for (let x = b.x; x < b.x + b.w; x++) {
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        const i = y * width + x;
        const d = dist[i]!;
        const g = network[i]!;
        if (d < wd || (d === wd && g !== 0 && g < wn)) {
          wd = d;
          wn = g;
        }
      }
    }
    if (wd === UNWATERED) wn = 0;
    nearest[k] = wn;
    nearestDist[k] = wd;
    if (isWaterProducer(b)) {
      const flow = networks[producerNetwork[k]! - 1];
      // Water too dirty under it stops a pump or tower (> 512, BALANCE §17 P, P4-04).
      if (flow && b.state === 'active' && powered[k] === 1 && hasAccess(world, b) && !pumpPolluted(pollution, width, b)) {
        const supply = producerSupply(state, b, 'water');
        if (supply > 0) {
          working[k] = 1;
          flow.supply += supply;
          flow.producers += 1;
        }
      }
    }
    const u = consumptionOf(b, 'water', factor);
    if (u === 0) continue;
    draws[k] = 1;
    const flow = networks[wn - 1];
    if (!flow) continue; // no network waters it: dry, but no network counts it
    use[k] = u;
    at[k] = wd;
    flow.demand += u;
    flow.consumers += 1;
    members[wn - 1]!.push(k);
  }

  const served = new Int8Array(buildings.length).fill(-1);
  for (let k = 0; k < buildings.length; k++) if (use[k] === 0 && draws[k] === 1) served[k] = 0;
  const tileOf = (k: number): TileIndex => buildings[k]!.y * width + buildings[k]!.x;
  for (const flow of networks) {
    const list = members[flow.network - 1]!;
    flow.spare = Math.max(0, flow.supply - flow.demand);
    if (flow.demand <= flow.supply) {
      for (const k of list) served[k] = 1;
      flow.served = list.length;
      continue;
    }
    // The radius shrinks (AP-27): nearest first, then anchor tile and id.
    list.sort((p, q) => at[p]! - at[q]! || tileOf(p) - tileOf(q) || buildings[p]!.id - buildings[q]!.id);
    let left = flow.supply;
    for (const k of list) {
      const ok = flow.firstUnserved === null && use[k]! <= left;
      served[k] = ok ? 1 : 0;
      if (ok) {
        left -= use[k]!;
        flow.served += 1;
      } else if (flow.firstUnserved === null) {
        flow.firstUnserved = tileOf(k);
        flow.radius = at[k]!;
      }
    }
    if (flow.supply <= 0) flow.radius = 0;
  }

  // The layer: a tile is watered within the radius of a working network; in reach of any network without water it
  // is short; buildings show whether they are served.
  const size = width * height;
  const layer = new Uint8Array(size);
  const tileCode = (n: number, d: number): number => {
    const flow = networks[n - 1];
    if (!flow) return WaterCode.None;
    return flow.supply > 0 && d < flow.radius ? WaterCode.On : WaterCode.Short;
  };
  const on = new Uint8Array(count + 1);
  const radius = new Int8Array(count + 1);
  for (const flow of networks) {
    on[flow.network] = flow.supply > 0 ? 1 : 0;
    radius[flow.network] = flow.radius;
  }
  for (let i = 0; i < size; i++) {
    const n = network[i]!;
    layer[i] = n === 0 || n > count ? WaterCode.None : on[n] === 1 && dist[i]! < radius[n]! ? WaterCode.On : WaterCode.Short;
  }
  for (let k = 0; k < buildings.length; k++) {
    const b = buildings[k]!;
    let value: number;
    const n = nearest[k]!;
    if (isWaterProducer(b)) value = working[k] ? WaterCode.On : n ? WaterCode.Short : WaterCode.None;
    else if (served[k] !== -1) value = served[k] === 1 ? WaterCode.On : n ? WaterCode.Short : WaterCode.None;
    else value = tileCode(n, nearestDist[k]!);
    for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) layer[y * width + x] = value;
  }

  const total: ResourceFlow = { supply: 0, demand: 0, spare: 0, producers: 0, consumers: 0, served: 0, firstUnserved: null, blackout: null };
  for (const flow of networks) {
    total.supply += flow.supply;
    total.demand += flow.demand;
    total.spare += flow.spare;
    total.producers += flow.producers;
    total.consumers += flow.consumers;
    total.served += flow.served;
    if (flow.supply > 0) total.firstUnserved ??= flow.firstUnserved;
  }
  for (const flow of networks) if (flow.supply <= 0) total.firstUnserved ??= flow.firstUnserved;
  return { field, networks, total, served, working, layer };
}

/** Saves the distribution's figures as `stats.waterGrids` (a new array: its field goes with it). */
export function commitWater(state: GameState, d: WaterDistribution): void {
  const next: PowerGridStats[] = d.networks.map((n) => ({ supply: n.supply, demand: n.demand }));
  fieldCache.set(next, d.field);
  state.stats.waterGrids = next;
  state.stats.waterSupply = d.total.supply;
  state.stats.waterDemand = d.total.demand;
}

/**
 * Whether a building at `rect` would get `use` m³ now: a working network waters it with that much to spare. A
 * footprint is watered by the network nearest to any of its tiles (`footprintWater`).
 */
export function wouldGetWater(state: GameState, rect: Footprint, use: number): boolean {
  const n = footprintWater(state.world, waterFieldOf(state), rect).network;
  return n !== 0 && waterNetworkWorks(state, n) && waterSpare(state, n) >= use;
}

/** 1 where any network's pipes or water buildings reach (6 tiles): the pipe tool's preview of a path. */
export function waterReach(world: World, tiles: readonly TileIndex[]): Uint8Array {
  const src = new Uint8Array(world.width * world.height);
  for (const i of tiles) src[i] = 1;
  return dilate(src, world.width, world.height, WATER_REACH);
}

/**
 * The shortest pipe route from network `from` to a network `to` accepts (P4-02, the autoplayer and test towns): pipes
 * lie under anything, so a 4-adjacent path of fewest tiles from a tile of `from`'s pipes or water buildings to a whole
 * pipe of an accepted network. It starts on `from`'s own tile (a pipe under a water building joins it) and ends beside
 * that pipe; the command skips the whole pipes on it for free. `null` when no route exists. Deterministic: a
 * breadth-first search with the neighbours in a fixed order.
 */
export function pipeRoute(state: GameState, from: number, to: (network: number) => boolean): { x: number; y: number }[] | null {
  const { world } = state;
  const { width, height } = world;
  const { network, dist } = waterFieldOf(state);
  const size = width * height;
  const prev = new Int32Array(size).fill(-2);
  const queue: number[] = [];
  for (let i = 0; i < size; i++) {
    if (dist[i] !== 0 || network[i] !== from) continue;
    prev[i] = -1;
    queue.push(i);
  }
  let goal = -1;
  for (let head = 0; head < queue.length && goal < 0; head++) {
    const i = queue[head]!;
    const x = i % width;
    const y = (i - x) / width;
    for (const j of [y > 0 ? i - width : -1, x < width - 1 ? i + 1 : -1, y < height - 1 ? i + width : -1, x > 0 ? i - 1 : -1]) {
      if (j < 0 || prev[j] !== -2) continue;
      prev[j] = i;
      if (world.pipe[j] === PipeCode.Pipe && network[j] !== from && to(network[j]!)) {
        goal = j;
        break;
      }
      queue.push(j);
    }
  }
  if (goal < 0) return null;
  const path: { x: number; y: number }[] = [];
  for (let i = prev[goal]!; i >= 0; i = prev[i]!) path.push({ x: i % width, y: Math.floor(i / width) });
  return path.reverse();
}
