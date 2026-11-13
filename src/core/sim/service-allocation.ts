// Allocation of one service's limited capacity (GAME_DESIGN proto-2 §3.2, P2-04). A pure function of
// plain lists — facilities with their status and capacity, consumers with their demand — so the month
// close, the inspector and tests share one algorithm; services.ts builds the lists from the GameState.
//
// A pair facility–consumer is admissible when the facility works, the consumer has road access and
// demand, and the Chebyshev distance between their footprints is within the facility's radius (an
// approximation, not travel time). Pairs are taken by distance, then facility id, then consumer id;
// each step gives min(capacity left, demand left), so a consumer is never served twice and nobody gets
// over 100% however many facilities reach it. Facilities far away do not help a consumer outside their
// radius, whatever capacity they have left.
//
// Pairs are found through spatial buckets of consumer anchors (ARCHITECTURE §7): a facility looks only
// at the buckets its reach box touches, so the work grows with the consumers near facilities, not with
// consumers × facilities.

import type { ConsumerCoverage, CoverageGap, FacilityLoad, FacilityStatus, ServiceAllocation } from '../contracts.ts';
import type { ServiceKind } from '../types.ts';

/** A footprint: top-left tile and size. */
export interface Footprint {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface AllocationFacility extends Footprint {
  id: number;
  status: FacilityStatus;
  /** Catalog capacity at 100% funding. */
  nominal: number;
  /** Capacity this month: `effectiveCapacity(nominal, funding)` while working; ignored (0) otherwise. */
  effective: number;
  /** Chebyshev reach from the nearest footprint tile. */
  radius: number;
}

export interface AllocationConsumer extends Footprint {
  /** Active R/C/I building id. */
  id: number;
  /** Whole units ≥ 0; 0: not a consumer of this service (it may still be `reached`). */
  demand: number;
  /** Road access of the building (a road connected to the highway within reach of its footprint). */
  road: boolean;
}

/** Chebyshev distance between the nearest tiles of two footprints: 1 side by side, 0 only if they overlap. */
export function footprintsDistance(a: Footprint, b: Footprint): number {
  const dx = Math.max(0, b.x - (a.x + a.w - 1), a.x - (b.x + b.w - 1));
  const dy = Math.max(0, b.y - (a.y + a.h - 1), a.y - (b.y + b.h - 1));
  return Math.max(dx, dy);
}

/** Side of a spatial bucket, in tiles. */
const BUCKET = 16;
/** A consumer footprint is at most this many tiles wide or tall (2×2 R/C/I). */
const MAX_SIDE = 2;

/** Consumers grouped by the bucket of their anchor tile (compressed rows: `start[k]..start[k + 1]`). */
interface Buckets {
  cols: number;
  rows: number;
  start: Int32Array;
  items: Int32Array;
}

function bucketConsumers(consumers: readonly AllocationConsumer[]): Buckets {
  let maxX = 0;
  let maxY = 0;
  for (const c of consumers) {
    maxX = Math.max(maxX, c.x);
    maxY = Math.max(maxY, c.y);
  }
  const cols = Math.floor(maxX / BUCKET) + 1;
  const rows = Math.floor(maxY / BUCKET) + 1;
  const cellOf = (c: AllocationConsumer): number => Math.floor(c.y / BUCKET) * cols + Math.floor(c.x / BUCKET);
  const start = new Int32Array(cols * rows + 1);
  for (const c of consumers) start[cellOf(c) + 1]! += 1;
  for (let k = 0; k < cols * rows; k++) start[k + 1]! += start[k]!;
  const fill = start.slice(0, cols * rows);
  const items = new Int32Array(consumers.length);
  // Consumers are in id order, so every bucket lists its consumers by id too.
  consumers.forEach((c, k) => {
    items[fill[cellOf(c)]!++] = k;
  });
  return { cols, rows, start, items };
}

/** Calls `visit(k)` for every consumer position whose anchor lies in a bucket the box overlaps. */
function forEachNear(b: Buckets, x0: number, y0: number, x1: number, y1: number, visit: (k: number) => void): void {
  const cx0 = Math.max(0, Math.floor(x0 / BUCKET));
  const cy0 = Math.max(0, Math.floor(y0 / BUCKET));
  const cx1 = Math.min(b.cols - 1, Math.floor(x1 / BUCKET));
  const cy1 = Math.min(b.rows - 1, Math.floor(y1 / BUCKET));
  for (let cy = cy0; cy <= cy1; cy++) {
    for (let cx = cx0; cx <= cx1; cx++) {
      const cell = cy * b.cols + cx;
      for (let p = b.start[cell]!; p < b.start[cell + 1]!; p++) visit(b.items[p]!);
    }
  }
}

function checkInput(facilities: readonly AllocationFacility[], consumers: readonly AllocationConsumer[]): void {
  for (const f of facilities) {
    const ok =
      Number.isInteger(f.nominal) && f.nominal >= 0 && Number.isInteger(f.radius) && f.radius >= 0 &&
      (f.status !== 'working' || (Number.isInteger(f.effective) && f.effective >= 0 && f.effective <= f.nominal));
    if (!ok) throw new RangeError(`allocate: facility ${f.id} has a bad capacity or radius`);
  }
  for (const c of consumers) {
    if (!Number.isInteger(c.demand) || c.demand < 0) throw new RangeError(`allocate: consumer ${c.id} has a bad demand`);
    if (c.w > MAX_SIDE || c.h > MAX_SIDE) throw new RangeError(`allocate: consumer ${c.id} is larger than ${MAX_SIDE}×${MAX_SIDE}`);
  }
}

/** The list in id order: as given when it already is (the building table is), else a sorted copy. */
function byId<T extends { id: number }>(list: readonly T[]): readonly T[] {
  for (let k = 1; k < list.length; k++) {
    if (list[k]!.id <= list[k - 1]!.id) return [...list].sort((a, b) => a.id - b.id);
  }
  return list;
}

/** Reach flags of a consumer, bit by bit. */
const IN_RANGE_WORKING = 1;
const IN_RANGE_DOWN = 2;

/**
 * Allocates the capacity of `facilities` to `consumers` (GAME_DESIGN §3.2). Input order does not
 * matter (both lists are taken by id); the result satisfies `allocationIssue`. Equal distances are
 * settled by facility id, then consumer id, so the same city always gives the same answer.
 */
export function allocate(
  service: ServiceKind,
  facilityList: readonly AllocationFacility[],
  consumerList: readonly AllocationConsumer[],
): ServiceAllocation {
  checkInput(facilityList, consumerList);
  const facilities = byId(facilityList);
  const consumers = byId(consumerList);
  const F = facilities.length;
  const C = consumers.length;
  const reach = new Uint8Array(C);
  // Admissible pairs as one sortable number: (distance · F + facility) · C + consumer, positions by id.
  let maxRadius = 0;
  for (const f of facilities) maxRadius = Math.max(maxRadius, f.radius);
  if (!Number.isSafeInteger((maxRadius + 1) * F * C)) throw new RangeError('allocate: too many facilities and consumers');
  const keys: number[] = [];
  if (C > 0 && F > 0) {
    const buckets = bucketConsumers(consumers);
    facilities.forEach((f, fi) => {
      const working = f.status === 'working';
      const r = f.radius;
      // A 2×2 consumer anchored one tile up or left of the box still reaches into it.
      forEachNear(buckets, f.x - r - (MAX_SIDE - 1), f.y - r - (MAX_SIDE - 1), f.x + f.w - 1 + r, f.y + f.h - 1 + r, (ci) => {
        const c = consumers[ci]!;
        const d = footprintsDistance(f, c);
        if (d > r) return;
        reach[ci]! |= working ? IN_RANGE_WORKING : IN_RANGE_DOWN;
        if (working && c.road && c.demand > 0 && f.effective > 0) keys.push((d * F + fi) * C + ci);
      });
    });
  }
  const order = Float64Array.from(keys).sort();

  const left = facilities.map((f) => (f.status === 'working' ? f.effective : 0));
  const facilityServed = new Array<number>(F).fill(0);
  const unmet = consumers.map((c) => c.demand);
  for (const key of order) {
    const ci = key % C;
    const fi = Math.floor(key / C) % F;
    const give = Math.min(left[fi]!, unmet[ci]!);
    if (give <= 0) continue;
    left[fi]! -= give;
    unmet[ci]! -= give;
    facilityServed[fi]! += give;
  }

  const loads: FacilityLoad[] = facilities.map((f, fi) => ({
    id: f.id,
    status: f.status,
    nominal: f.nominal,
    effective: f.status === 'working' ? f.effective : 0,
    served: facilityServed[fi]!,
  }));
  const covered: ConsumerCoverage[] = [];
  const reached: number[] = [];
  let demand = 0;
  let served = 0;
  consumers.forEach((c, ci) => {
    if (c.demand === 0) {
      if (c.road && (reach[ci]! & IN_RANGE_WORKING) !== 0) reached.push(c.id);
      return;
    }
    const got = c.demand - unmet[ci]!;
    demand += c.demand;
    served += got;
    covered.push({ id: c.id, demand: c.demand, served: got, coverage: got / c.demand, gap: gapOf(c, got, reach[ci]!) });
  });
  return { service, demand, served, facilities: loads, consumers: covered, reached };
}

function gapOf(c: AllocationConsumer, served: number, reach: number): CoverageGap {
  if (served === c.demand) return 'none';
  if (!c.road) return 'no_road';
  if ((reach & IN_RANGE_WORKING) !== 0) return 'over_capacity';
  return (reach & IN_RANGE_DOWN) !== 0 ? 'not_working' : 'out_of_range';
}

/**
 * Effect coverage of building `id` (0..1, P2-D19): served / demand for a consumer, 1 for a building
 * without demand that a working facility reaches (`reached`), 0 for anything else — no facility, no
 * effect. Binary searches the allocation's lists (ascending ids).
 */
export function effectCoverage(a: ServiceAllocation, id: number): number {
  const k = searchIds(a.consumers.length, (m) => a.consumers[m]!.id, id);
  if (k >= 0) return a.consumers[k]!.coverage;
  return searchIds(a.reached.length, (m) => a.reached[m]!, id) >= 0 ? 1 : 0;
}

/** Position of `id` among `length` ascending ids read by `idAt`, or −1. */
function searchIds(length: number, idAt: (k: number) => number, id: number): number {
  let lo = 0;
  let hi = length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const at = idAt(mid);
    if (at === id) return mid;
    if (at < id) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/**
 * Effect coverage of every building with demand or reach, by id (monthly loops over many buildings:
 * one map instead of a search each). Buildings missing from the map have 0.
 */
export function coverageMap(a: ServiceAllocation): Map<number, number> {
  const map = new Map<number, number>();
  for (const c of a.consumers) map.set(c.id, c.coverage);
  for (const id of a.reached) map.set(id, 1);
  return map;
}
