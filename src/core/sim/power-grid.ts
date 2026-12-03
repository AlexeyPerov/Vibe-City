// Power grids (GAME_DESIGN proto-4 §2, DECISIONS P4-D05; BALANCE §14 P, X30; AP-24–AP-26). Power travels from a
// plant through conductors: power line tiles, every footprint tile of any building in any state (site, working,
// abandoned, ruin) and R/C/I zone tiles with a lot or without. Roads and the highway, trees, bare land and landfill
// do not conduct. Two conductors at most 4 tiles apart (Chebyshev, AP-25) belong to one grid: power jumps a road or
// a gap of three tiles. A grid is powered when a plant in it works; supply, demand, spare and the rolling blackout
// (AP-24) are each grid's own — a plant feeds only its grid, and a grid without a working plant gives nobody power.
//
// Grids are numbered 1..n by their first tile, row by row. Their supply and demand (with this month's reservations)
// are saved in `stats.powerGrids`; the tile labels are derived from the conductors and kept for the stats array they
// belong to, so a loaded city labels its tiles again from the same layers (every change of conductors recomputes:
// `afterMapEdit`).

import { BALANCE } from '../config/balance.ts';
import type { GameState, PowerGridStats } from '../state.ts';
import { isRciZone, RoadType, ZoneType, type TileIndex } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { PowerCode, PowerLineCode, type World } from '../world/world.ts';
import {
  consumptionFactor,
  consumptionOf,
  producedBy,
  producerSupply,
  rollingBlackout,
  type Blackout,
  type ResourceFlow,
} from './resources.ts';

/** How far power travels from a conductor (BALANCE §14 P, X30 → 4; Chebyshev, AP-25). */
export const POWER_REACH = BALANCE.networks.powerLine.reach;

type Footprint = Pick<Building, 'x' | 'y' | 'w' | 'h'>;

/** Whether tile `i` conducts power (AP-26): a power line, any building, an R/C/I zone. */
export function isConductor(world: World, i: TileIndex): boolean {
  return world.powerLine[i] === PowerLineCode.Line || world.building[i] !== 0 || isRciZone(world.zone[i] ?? 0);
}

/** Tile labels of the power grids: 1..`count` on conductors, 0 elsewhere. */
export interface GridLabels {
  label: Int32Array;
  count: number;
}

/**
 * Labels the power grids of `world`: the components of conductors where two at most `POWER_REACH` apart are
 * neighbours. First the 8-neighbours join (a built-up block is one piece at once); then only conductors on the edge
 * of their piece (with a non-conductor among their 8 neighbours) look for each other across gaps. That is enough:
 * if two pieces come within the reach anywhere, walking the straight king path between the two tiles leaves each
 * piece at an edge tile, and those two edge tiles are no farther apart.
 */
export function labelGrids(world: World): GridLabels {
  const { width, height } = world;
  const size = width * height;
  const conductor = new Uint8Array(size);
  for (let i = 0; i < size; i++) if (isConductor(world, i)) conductor[i] = 1;
  const parent = new Int32Array(size);
  for (let i = 0; i < size; i++) parent[i] = i;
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
  const edge = new Uint8Array(size);
  const edges: number[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (conductor[i] === 0) continue;
      let open = false;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if ((dx === 0 && dy === 0) || nx < 0 || nx >= width) continue;
          const j = ny * width + nx;
          if (conductor[j] === 0) open = true;
          else if (j > i) union(i, j);
        }
      }
      if (open) {
        edge[i] = 1;
        edges.push(i);
      }
    }
  }
  // Edge tiles across gaps: the forward half of the window is enough, each pair is seen from its first tile.
  const r = POWER_REACH;
  for (const i of edges) {
    const x = i % width;
    const y = (i - x) / width;
    for (let dy = 0; dy <= r && y + dy < height; dy++) {
      const row = (y + dy) * width;
      for (let dx = dy === 0 ? 2 : -r; dx <= r; dx++) {
        const nx = x + dx;
        if (nx < 0 || nx >= width || (dy <= 1 && dx >= -1 && dx <= 1)) continue;
        const j = row + nx;
        if (edge[j] === 1) union(i, j);
      }
    }
  }
  const label = new Int32Array(size);
  const byRoot = new Int32Array(size);
  let count = 0;
  for (let i = 0; i < size; i++) {
    if (conductor[i] === 0) continue;
    const root = find(i);
    if (byRoot[root] === 0) byRoot[root] = ++count;
    label[i] = byRoot[root]!;
  }
  return { label, count };
}

/**
 * 1 where a tile of `src` lies within `r` tiles (Chebyshev): a square window, done as a row pass and a column pass
 * of running counts.
 */
export function dilate(src: Uint8Array, width: number, height: number, r: number): Uint8Array {
  const rows = new Uint8Array(src.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let count = 0;
    for (let x = 0; x < Math.min(r, width); x++) count += src[row + x]!;
    for (let x = 0; x < width; x++) {
      if (x + r < width) count += src[row + x + r]!;
      if (x - r - 1 >= 0) count -= src[row + x - r - 1]!;
      rows[row + x] = count > 0 ? 1 : 0;
    }
  }
  const out = new Uint8Array(src.length);
  for (let x = 0; x < width; x++) {
    let count = 0;
    for (let y = 0; y < Math.min(r, height); y++) count += rows[y * width + x]!;
    for (let y = 0; y < height; y++) {
      if (y + r < height) count += rows[(y + r) * width + x]!;
      if (y - r - 1 >= 0) count -= rows[(y - r - 1) * width + x]!;
      out[y * width + x] = count > 0 ? 1 : 0;
    }
  }
  return out;
}

/** The labels of `stats.powerGrids` they were computed for; a loaded or cloned state labels its tiles again. */
const labelCache = new WeakMap<readonly PowerGridStats[], GridLabels>();

/** Tile labels of the grids `state.stats.powerGrids` describes. */
export function gridLabels(state: GameState): GridLabels {
  const grids = state.stats.powerGrids;
  let labels = labelCache.get(grids);
  if (!labels) {
    labels = labelGrids(state.world);
    labelCache.set(grids, labels);
  }
  return labels;
}

/** The grid of tile `i` (1..n), 0 where it is not a conductor. */
export function gridAt(state: GameState, i: TileIndex): number {
  return gridLabels(state).label[i] ?? 0;
}

/** The grid of a building: its anchor tile's (a footprint is one grid). */
export function gridOf(state: GameState, b: Pick<Building, 'x' | 'y'>): number {
  return gridAt(state, b.y * state.world.width + b.x);
}

/** Free power of grid `grid` as of the last recompute plus this month's reservations (T08); 0 for no grid. */
export function gridSpare(state: GameState, grid: number): number {
  const g = state.stats.powerGrids[grid - 1];
  return g ? Math.max(0, g.supply - g.demand) : 0;
}

/** Whether grid `grid` has a working plant (supply as of the last recompute). */
export function gridPowered(state: GameState, grid: number): boolean {
  return (state.stats.powerGrids[grid - 1]?.supply ?? 0) > 0;
}

/**
 * Books `amount` MWh more consumption in grid `grid` until the next recompute (and in the city total), e.g. a growth
 * step in the middle of a month (T08), so two steps in one month cannot take the same spare power twice.
 */
export function reserveGridCapacity(state: GameState, grid: number, amount: number): void {
  const g = state.stats.powerGrids[grid - 1];
  if (!g) return;
  g.demand += amount;
  state.stats.powerDemand += amount;
}

/**
 * The grids a footprint at `rect` would join if it were a conductor: every grid with a conductor on it or within
 * `POWER_REACH` of it (Chebyshev), ascending.
 */
export function gridsNear(state: GameState, rect: Footprint): number[] {
  const { world } = state;
  const { label } = gridLabels(state);
  const found = new Set<number>();
  const r = POWER_REACH;
  for (let y = Math.max(0, rect.y - r); y <= Math.min(world.height - 1, rect.y + rect.h - 1 + r); y++) {
    for (let x = Math.max(0, rect.x - r); x <= Math.min(world.width - 1, rect.x + rect.w - 1 + r); x++) {
      const g = label[y * world.width + x]!;
      if (g !== 0) found.add(g);
    }
  }
  return [...found].sort((a, b) => a - b);
}

/**
 * The grids a building or lot at `at` draws from: its own (its anchor is a conductor), or — for a tile that is not a
 * conductor as of the last recompute, e.g. a lot zoned since — every grid it would join (`gridsNear`).
 */
export function sourceGrids(state: GameState, at: Footprint): number[] {
  const g = gridOf(state, at);
  return g !== 0 ? [g] : gridsNear(state, at);
}

/** Supply and demand of `grids` together: what one grid made of them would have. */
export function joinedGrid(state: GameState, grids: readonly number[]): PowerGridStats {
  let supply = 0;
  let demand = 0;
  for (const g of grids) {
    const s = state.stats.powerGrids[g - 1];
    if (!s) continue;
    supply += s.supply;
    demand += s.demand;
  }
  return { supply, demand };
}

/**
 * Whether a consumer drawing `use` MWh at `rect` would get power now: the grids it would join together have a
 * working plant and `use` to spare (a new building joins every grid within the reach, `gridsNear`).
 */
export function wouldGetPower(state: GameState, rect: Footprint, use: number): boolean {
  const { supply, demand } = joinedGrid(state, gridsNear(state, rect));
  return supply > 0 && supply - demand >= use;
}

/** Any footprint tile has road access (a road connected to the highway within the radius): a plant needs it (P3-D22). */
function hasAccess(world: World, b: Footprint): boolean {
  for (let y = b.y; y < b.y + b.h; y++) {
    for (let x = b.x; x < b.x + b.w; x++) if (world.access[y * world.width + x] === 1) return true;
  }
  return false;
}

/** One grid's distribution. */
export interface PowerGridFlow extends ResourceFlow {
  /** Its number (1..n). */
  grid: number;
}

/** Power over every grid. */
export interface PowerDistribution {
  labels: GridLabels;
  /** By grid number − 1. */
  grids: PowerGridFlow[];
  /** The city: sums over the grids (the blackout too: dark buildings and cut of every grid in one). */
  total: ResourceFlow;
  /** By position in `state.buildings`: −1 not a consumer, 0 left without power, 1 served. */
  served: Int8Array;
  /** By position: 1 for a plant that works (finished, road access, output after funding). */
  working: Uint8Array;
  /** The next `power` layer (`PowerCode`). */
  layer: Uint8Array;
}

/**
 * Distributes power grid by grid (GAME_DESIGN proto-4 §2): a plant works when it is finished, has road access
 * (P3-D22) and gives something (`producerSupply` — funding, the waste-to-energy plant's burning); every active
 * consumer draws from its own grid; a grid short of demand with a plant has a rolling blackout of its consumers
 * (AP-24), one without a plant serves nobody. Pure: the caller commits the layer and the stats. `labels`: the grids
 * of the world as it is (computed by default; a caller that knows no conductor changed passes `gridLabels`).
 */
export function distributePower(state: GameState, labels: GridLabels = labelGrids(state.world)): PowerDistribution {
  const { world, buildings } = state;
  const { width, height } = world;
  const { label, count } = labels;
  const grids: PowerGridFlow[] = [];
  for (let g = 1; g <= count; g++) {
    grids.push({ grid: g, supply: 0, demand: 0, spare: 0, producers: 0, consumers: 0, served: 0, firstUnserved: null, blackout: null });
  }
  const gridOfK = (b: Building): number => label[b.y * width + b.x]!;
  const working = new Uint8Array(buildings.length);
  const factor = consumptionFactor(state, 'power');
  const use = new Float64Array(buildings.length);
  const members: number[][] = Array.from({ length: count }, () => []);
  // Each building's role, once: 1 a power producer (the layer pass below reads it again).
  const plant = new Uint8Array(buildings.length);
  for (let k = 0; k < buildings.length; k++) {
    const b = buildings[k]!;
    const flow = grids[gridOfK(b) - 1];
    if (!flow) continue;
    if (producedBy(b) === 'power') plant[k] = 1;
    if (plant[k] === 1 && b.state === 'active' && hasAccess(world, b)) {
      const supply = producerSupply(state, b, 'power');
      if (supply > 0) {
        working[k] = 1;
        flow.supply += supply;
        flow.producers += 1;
      }
    }
    const u = consumptionOf(b, 'power', factor);
    if (u === 0) continue;
    use[k] = u;
    flow.demand += u;
    flow.consumers += 1;
    members[gridOfK(b) - 1]!.push(k);
  }

  const served = new Int8Array(buildings.length).fill(-1);
  const tileOf = (k: number): TileIndex => buildings[k]!.y * width + buildings[k]!.x;
  for (const flow of grids) {
    const list = members[flow.grid - 1]!;
    flow.spare = Math.max(0, flow.supply - flow.demand);
    if (flow.demand <= flow.supply) {
      for (const k of list) served[k] = 1;
      flow.served = list.length;
    } else if (flow.supply > 0) {
      const out = rollingBlackout(state, list, use, flow.demand, flow.supply, served);
      flow.blackout = out.blackout;
      flow.served = list.length - out.blackout.dark;
      flow.firstUnserved = out.first === null ? null : tileOf(out.first);
    } else {
      for (const k of list) served[k] = 0;
      flow.firstUnserved = list.length > 0 ? tileOf(list[0]!) : null;
    }
  }

  // The layer: what reaches each tile, then what each building gets.
  const size = width * height;
  const poweredSrc = new Uint8Array(size);
  const spareSrc = new Uint8Array(size);
  const gridPowered = new Uint8Array(count + 1);
  const gridSpare = new Uint8Array(count + 1);
  for (const flow of grids) {
    if (flow.supply <= 0) continue;
    gridPowered[flow.grid] = 1;
    if (flow.spare > 0) gridSpare[flow.grid] = 1;
  }
  for (let i = 0; i < size; i++) {
    const g = label[i]!;
    if (g === 0 || gridPowered[g] === 0) continue;
    poweredSrc[i] = 1;
    if (gridSpare[g] === 1) spareSrc[i] = 1;
  }
  const powered = dilate(poweredSrc, width, height, POWER_REACH);
  const spare = dilate(spareSrc, width, height, POWER_REACH);
  const layer = new Uint8Array(size);
  for (let i = 0; i < size; i++) layer[i] = spare[i] ? PowerCode.On : powered[i] ? PowerCode.Short : PowerCode.None;
  for (let k = 0; k < buildings.length; k++) {
    const b = buildings[k]!;
    const flow = grids[gridOfK(b) - 1];
    let value: number;
    if (!flow || flow.supply <= 0) value = PowerCode.None;
    else if (plant[k] === 1) value = working[k] ? PowerCode.On : PowerCode.Short;
    else if (served[k] !== -1) value = served[k] === 1 ? PowerCode.On : PowerCode.Short;
    else value = flow.spare > 0 ? PowerCode.On : PowerCode.Short;
    for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) layer[y * width + x] = value;
  }

  const total: ResourceFlow = { supply: 0, demand: 0, spare: 0, producers: 0, consumers: 0, served: 0, firstUnserved: null, blackout: null };
  let blackout: Blackout | null = null as Blackout | null;
  let firstDark: TileIndex | null = null;
  let firstUnpowered: TileIndex | null = null;
  for (const flow of grids) {
    total.supply += flow.supply;
    total.demand += flow.demand;
    total.spare += flow.spare;
    total.producers += flow.producers;
    total.consumers += flow.consumers;
    total.served += flow.served;
    const b = flow.blackout;
    if (b !== null) {
      blackout = blackout === null ? { ...b } : { month: b.month, phase: b.phase, dark: blackout.dark + b.dark, cut: blackout.cut + b.cut };
      firstDark ??= flow.firstUnserved;
    } else {
      firstUnpowered ??= flow.firstUnserved;
    }
  }
  total.blackout = blackout;
  // The camera goes to the first blackout before any grid without a plant.
  total.firstUnserved = firstDark ?? firstUnpowered;
  return { labels, grids, total, served, working, layer };
}

/** Grids with consumers but no working plant: "a grid without a plant" (`power_shortage`). */
export function unpoweredGrids(grids: readonly PowerGridFlow[]): PowerGridFlow[] {
  return grids.filter((g) => g.supply <= 0 && g.consumers > 0);
}

/** Saves the distribution's grid figures as `stats.powerGrids` (a new array: its labels go with it). */
export function commitGrids(state: GameState, d: PowerDistribution): void {
  const next: PowerGridStats[] = d.grids.map((g) => ({ supply: g.supply, demand: g.demand }));
  labelCache.set(next, d.labels);
  state.stats.powerGrids = next;
  state.stats.powerSupply = d.total.supply;
  state.stats.powerDemand = d.total.demand;
}

/** Most non-conducting tiles a route crosses between two of its line or conductor tiles: power jumps 3 (AP-25). */
const MAX_GAP = POWER_REACH - 1;

/** Route costs (`lineRoute`): a line tile; a tile power must jump (dearer, so a line does not hop along a road). */
const LINE_STEP = 2;
const JUMP_STEP = 3;

/**
 * The cheapest power line route from grid `from` to a grid `to` accepts (P4-01, the autoplayer and test towns): a
 * path of 4-adjacent tiles that starts next to a conductor of `from` and ends on a conductor of an accepted grid.
 * Bare land and trees on it take a line; conductors of any grid are free; roads, the highway and landfill are free
 * to the city but power must jump them — at most 3 in a row (`buildPowerLine` skips them) — and they cost the route
 * more than a line tile, so the line runs straight across a road instead of hopping along it. `null` when no route
 * exists. Returned without the conductors at either end. Deterministic: Dial's search over (tile, gap) by cost, the
 * neighbours in a fixed order.
 */
export function lineRoute(state: GameState, from: number, to: (grid: number) => boolean): { x: number; y: number }[] | null {
  const { world } = state;
  const { width, height } = world;
  const size = width * height;
  const { label } = gridLabels(state);
  const states = size * (MAX_GAP + 1);
  const dist = new Int32Array(states).fill(0x7fffffff);
  const prev = new Int32Array(states).fill(-1);
  const buckets: number[][] = [[]];
  for (let i = 0; i < size; i++) {
    if (label[i] !== from) continue;
    dist[i * (MAX_GAP + 1)] = 0;
    buckets[0]!.push(i * (MAX_GAP + 1));
  }
  const bare = (i: number): boolean =>
    world.road[i] === RoadType.None && world.zone[i] === ZoneType.None && world.building[i] === 0 && world.powerLine[i] === PowerLineCode.None;
  let goal = -1;
  for (let cost = 0; cost < buckets.length && goal < 0; cost++) {
    const level = buckets[cost] ?? [];
    for (let k = 0; k < level.length && goal < 0; k++) {
      const s = level[k]!;
      if (dist[s] !== cost) continue; // reached cheaper since
      const i = Math.floor(s / (MAX_GAP + 1));
      const g = label[i]!;
      if (g !== 0 && g !== from && to(g)) {
        goal = s;
        break;
      }
      const gap = s % (MAX_GAP + 1);
      const x = i % width;
      const y = (i - x) / width;
      const next = [y > 0 ? i - width : -1, x < width - 1 ? i + 1 : -1, y < height - 1 ? i + width : -1, x > 0 ? i - 1 : -1];
      for (const j of next) {
        if (j < 0) continue;
        let step: number;
        let nextGap: number;
        if (label[j] !== 0) {
          step = 0;
          nextGap = 0;
        } else if (bare(j)) {
          step = LINE_STEP;
          nextGap = 0;
        } else {
          step = JUMP_STEP;
          nextGap = gap + 1;
          if (nextGap > MAX_GAP) continue;
        }
        const t = j * (MAX_GAP + 1) + nextGap;
        const c = cost + step;
        if (c >= dist[t]!) continue;
        dist[t] = c;
        prev[t] = s;
        while (buckets.length <= c) buckets.push([]);
        buckets[c]!.push(t);
      }
    }
  }
  if (goal < 0) return null;
  const path: { x: number; y: number }[] = [];
  for (let s = prev[goal]!; s >= 0 && prev[s] !== -1; s = prev[s]!) {
    const i = Math.floor(s / (MAX_GAP + 1));
    path.push({ x: i % width, y: Math.floor(i / width) });
  }
  path.reverse();
  // Drop the conductors at the start: the route begins where it leaves grid `from`.
  let k = 0;
  while (k < path.length && label[path[k]!.y * width + path[k]!.x] === from) k++;
  return path.slice(k);
}
