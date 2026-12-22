// Demand caps (GAME_DESIGN proto-5 §6, P5-04; BALANCE §12): nine developer types have a cap on their city-wide
// population — residents for R, jobs for Co and I; shops (Cs) have none. Demand near a cap reaches at most
// `scale · (1 − used / cap)` (C01 p. 69): at the cap a type does not grow whatever else wants it. A cap is its initial
// value plus what relieves it now:
// - R (each of R1, R2, R3): every working park its catalog relief × parks funding (linear, AP-17), every finished
//   clinic and medical center 20;
// - Co (each of Co2, Co3): the connections to SimNation — the empty map edge, one neighbour all round (answer 3а of
//   proto-3, research 01 §5.1): the two ends of the highway and every road that runs into the border, linked to the
//   city's network (AP-52, `outwardMask` in rules/roads.ts). Each kind counts 1st / 2nd / 3rd with diminishing relief
//   and the first × log₂(n + 1) in all past the third (D, C01 p. 72);
// - I (ID, IM, IHT; farms get none): +20 a freight trip that reaches a connection; trips need traffic (proto-7), so a
//   month counts the jobs of ID, IM and IHT × 0.1 while the city's network has a connection (AP-51). Every occupied
//   job of a building with road access is linked to the highway, whose ends are connections.
// The farms' cap (IA) is filled by the jobs of every C and I type but IA (X26 → the guide). Tearing a source down gives
// the old cap back: everything here is derived — a pure function of the buildings, the roads, parks funding and the
// city's stats, never saved and never touching the RNG.

import { BALANCE } from '../config/balance.ts';
import { kindsOfRole } from '../config/civic.ts';
import { HIGHWAY_NET, outwardMask, type RoadGrid } from '../rules/roads.ts';
import type { CityStats, GameState } from '../state.ts';
import { perType, RoadType, type DeveloperType, type PerType, type TileIndex } from '../types.ts';
import type { World } from '../world/world.ts';
import { workingParks } from './parks.ts';

const DC = BALANCE.demandCaps;

/** The capped types (BALANCE §12 P): every type but the three kinds of shops. */
export type CappedType = keyof typeof DC.initial;
export const CAPPED_TYPES = Object.keys(DC.initial) as CappedType[];

export function isCappedType(t: DeveloperType): t is CappedType {
  return t in DC.initial;
}

/** The types each source relieves. */
const R_TYPES: readonly CappedType[] = ['R1', 'R2', 'R3'];
const CO_TYPES: readonly CappedType[] = ['Co2', 'Co3'];
const FREIGHT_TYPES: readonly CappedType[] = ['ID', 'IM', 'IHT'];

/** What relieves a cap now, by source. */
export interface CapRelief {
  /** Working parks × parks funding (R). */
  parks: number;
  /** Clinics and medical centers (R). */
  clinics: number;
  /** Connections to SimNation (Co). */
  connections: number;
  /** Freight trips to a connection (ID, IM, IHT; AP-51). */
  freight: number;
}

/** One type's cap now. */
export interface TypeCap {
  initial: number;
  relief: CapRelief;
  /** initial + every relief. */
  cap: number;
  /** What fills it: the type's residents or occupied jobs (IA: the jobs of every C and I type but IA, X26). */
  used: number;
  /** The most its demand reaches: scale · (1 − used / cap), between 0 and scale. */
  max: number;
}

/** Connections to SimNation by kind: highway ends and roads to the edge, linked to the city's network. */
export interface SimNationConnections {
  highway: number;
  road: number;
}

/** Relief of the first `n` connections of one kind: the table for the first ones, then first × log₂(n + 1) (D). */
export function connectionRelief(steps: readonly number[], n: number): number {
  if (n <= 0) return 0;
  if (n <= steps.length) {
    let sum = 0;
    for (let k = 0; k < n; k++) sum += steps[k] ?? 0;
    return sum;
  }
  return Math.round((steps[0] ?? 0) * Math.log2(n + 1));
}

/** What `connections` relieve each Co type. */
export function officeRelief(connections: SimNationConnections): number {
  return connectionRelief(DC.connections.highway, connections.highway) + connectionRelief(DC.connections.road, connections.road);
}

/** Every edge tile once, corners included once. */
function forEachEdgeTile(width: number, height: number, visit: (x: number, y: number) => void): void {
  for (let x = 0; x < width; x++) {
    visit(x, 0);
    if (height > 1) visit(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    visit(0, y);
    if (width > 1) visit(width - 1, y);
  }
}

/** The connections of `grid` whose tiles `linked` says are on the city's network. */
function countConnections(grid: RoadGrid, linked: (i: TileIndex) => boolean): SimNationConnections {
  const out: SimNationConnections = { highway: 0, road: 0 };
  forEachEdgeTile(grid.width, grid.height, (x, y) => {
    if (outwardMask(grid, x, y) === 0) return;
    const i = y * grid.width + x;
    if (!linked(i)) return;
    if (grid.road[i] === RoadType.Highway) out.highway += 1;
    else out.road += 1;
  });
  return out;
}

/** The city's connections to SimNation now: edge tiles that leave the map on the highway's network (`roadNet`). */
export function simNationConnections(world: World): SimNationConnections {
  return countConnections(world, (i) => world.roadNet[i] === HIGHWAY_NET);
}

/**
 * The connections if new roads were built on `tiles` (the road tool's preview, P5-04): the road layer copied with them,
 * the network flooded from the highway over the copy.
 */
export function connectionsWithRoads(world: World, tiles: readonly TileIndex[]): SimNationConnections {
  const { width, height } = world;
  const road = world.road.slice();
  for (const i of tiles) if (road[i] === RoadType.None) road[i] = RoadType.Road;
  const linked = new Uint8Array(road.length);
  const queue = new Int32Array(road.length);
  let tail = 0;
  for (let i = 0; i < road.length; i++) {
    if (road[i] !== RoadType.Highway) continue;
    linked[i] = 1;
    queue[tail++] = i;
  }
  const visit = (j: number): void => {
    if (road[j] === RoadType.None || linked[j]) return;
    linked[j] = 1;
    queue[tail++] = j;
  };
  for (let head = 0; head < tail; head++) {
    const i = queue[head] ?? 0;
    const x = i % width;
    if (i >= width) visit(i - width);
    if (x < width - 1) visit(i + 1);
    if (i + width < road.length) visit(i + width);
    if (x > 0) visit(i - 1);
  }
  return countConnections({ width, height, road }, (i) => linked[i] === 1);
}

/** What the working parks relieve each R type now: their catalog relief × parks funding (linear, AP-17). */
export function parkCapRelief(state: GameState): number {
  const relief: Readonly<Record<string, number>> = DC.parkRelief;
  let sum = 0;
  for (const b of workingParks(state)) sum += relief[b.kind] ?? 0;
  return (sum * state.economy.funding.parks) / 100;
}

const HEALTH_KINDS: readonly string[] = kindsOfRole('health');

/** What the finished clinics and medical centers relieve each R type (20 each). */
export function clinicCapRelief(state: GameState): number {
  let n = 0;
  for (const b of state.buildings) if (b.state === 'active' && HEALTH_KINDS.includes(b.kind)) n += 1;
  return n * DC.clinicRelief;
}

/** Freight trips a month that reach a connection (AP-51): jobs of ID, IM and IHT × 0.1, none without a connection. */
export function freightTrips(stats: Pick<CityStats, 'typePopulation'>, connections: SimNationConnections): number {
  if (connections.highway + connections.road === 0) return 0;
  let jobs = 0;
  for (const t of FREIGHT_TYPES) jobs += stats.typePopulation[t];
  return jobs * DC.freight.tripsPerJob;
}

/** The most a type's demand reaches at `used` of `cap` (C01 p. 69): scale · (1 − used / cap), between 0 and scale. */
export function capMax(used: number, cap: number): number {
  const scale = BALANCE.typeDemand.scale;
  if (cap <= 0) return 0;
  return Math.min(scale, Math.max(0, scale * (1 - used / cap)));
}

/** What fills a type's cap: its own population, the farms' the jobs of every other C and I type (X26). */
export function capUsed(stats: Pick<CityStats, 'typePopulation' | 'jobsC' | 'jobsI'>, t: CappedType): number {
  if (t === 'IA') return stats.jobsC + stats.jobsI - stats.typePopulation.IA;
  return stats.typePopulation[t];
}

/** Everything that sets the caps now, for the demand and the panels. */
export interface DemandCaps {
  /** The cap of each capped type; `null` for shops (no cap). */
  types: PerType<TypeCap | null>;
  connections: SimNationConnections;
  /** Freight trips counted this month (AP-51). */
  freightTrips: number;
}

/** The caps of every type now (GAME_DESIGN proto-5 §6) from the state and the city's stats. */
export function demandCaps(state: GameState, stats: Pick<CityStats, 'typePopulation' | 'jobsC' | 'jobsI'>): DemandCaps {
  const connections = simNationConnections(state.world);
  const parks = parkCapRelief(state);
  const clinics = clinicCapRelief(state);
  const offices = officeRelief(connections);
  const trips = freightTrips(stats, connections);
  const freight = trips * DC.freight.reliefPerTrip;
  const types = perType((t): TypeCap | null => {
    if (!isCappedType(t)) return null;
    const relief: CapRelief = {
      parks: R_TYPES.includes(t) ? parks : 0,
      clinics: R_TYPES.includes(t) ? clinics : 0,
      connections: CO_TYPES.includes(t) ? offices : 0,
      freight: FREIGHT_TYPES.includes(t) ? freight : 0,
    };
    const initial = DC.initial[t];
    const cap = initial + relief.parks + relief.clinics + relief.connections + relief.freight;
    const used = capUsed(stats, t);
    return { initial, relief, cap, used, max: capMax(used, cap) };
  });
  return { types, connections, freightTrips: trips };
}
