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
// Pairs are found through spatial buckets (ARCHITECTURE §7): every bucket lists the facilities whose
// reach box touches it, and a consumer looks only at the facilities of its anchor's bucket, so the work
// grows with the consumers near facilities, not with consumers × facilities. Consumers are visited in id
// order and a bucket lists its facilities in id order, so one stable counting sort by (distance, facility)
// puts the pairs in the order of the rule without comparing them (P2-13, P2-D33).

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
  /** Capacity this month: `serviceCapacity` (funding curve and strike, may exceed `nominal`) while working; ignored (0) otherwise. */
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
const BUCKET = 8;
/** A consumer footprint is at most this many tiles wide or tall (2×2 R/C/I). */
const MAX_SIDE = 2;

/** Facilities grouped by the buckets their reach box overlaps (compressed rows: `start[k]..start[k + 1]`). */
interface Buckets {
  cols: number;
  rows: number;
  start: Int32Array;
  items: Int32Array;
}

/**
 * The bucket grid covers the consumer anchors (tile coordinates ≥ 0); a facility is listed in every
 * bucket its reach box overlaps — the box of anchors whose footprint may lie within its radius (a 2×2
 * consumer anchored one tile up or left of the box still reaches into it). Facilities are given in id
 * order, so every bucket lists them by id too.
 */
function bucketFacilities(facilities: readonly AllocationFacility[], consumers: readonly AllocationConsumer[]): Buckets {
  let maxX = 0;
  let maxY = 0;
  for (const c of consumers) {
    if (c.x > maxX) maxX = c.x;
    if (c.y > maxY) maxY = c.y;
  }
  const cols = Math.floor(maxX / BUCKET) + 1;
  const rows = Math.floor(maxY / BUCKET) + 1;
  const cells = cols * rows;
  const boxes = new Int32Array(facilities.length * 4);
  facilities.forEach((f, fi) => {
    const r = f.radius;
    boxes[4 * fi] = Math.max(0, Math.floor((f.x - r - (MAX_SIDE - 1)) / BUCKET));
    boxes[4 * fi + 1] = Math.max(0, Math.floor((f.y - r - (MAX_SIDE - 1)) / BUCKET));
    boxes[4 * fi + 2] = Math.min(cols - 1, Math.floor((f.x + f.w - 1 + r) / BUCKET));
    boxes[4 * fi + 3] = Math.min(rows - 1, Math.floor((f.y + f.h - 1 + r) / BUCKET));
  });
  const start = new Int32Array(cells + 1);
  const forEachCell = (fi: number, visit: (cell: number) => void): void => {
    for (let cy = boxes[4 * fi + 1]!; cy <= boxes[4 * fi + 3]!; cy++) {
      for (let cx = boxes[4 * fi]!; cx <= boxes[4 * fi + 2]!; cx++) visit(cy * cols + cx);
    }
  };
  for (let fi = 0; fi < facilities.length; fi++) forEachCell(fi, (cell) => (start[cell + 1]! += 1));
  for (let k = 0; k < cells; k++) start[k + 1]! += start[k]!;
  const fill = start.slice(0, cells);
  const items = new Int32Array(start[cells]!);
  for (let fi = 0; fi < facilities.length; fi++) forEachCell(fi, (cell) => (items[fill[cell]!++] = fi));
  return { cols, rows, start, items };
}

/** A growable list of admissible pairs: sort key `distance · F + facility` and consumer position. */
class Pairs {
  key = new Int32Array(1024);
  consumer = new Int32Array(1024);
  length = 0;

  push(key: number, consumer: number): void {
    if (this.length === this.key.length) {
      const key = new Int32Array(this.length * 2);
      const con = new Int32Array(this.length * 2);
      key.set(this.key);
      con.set(this.consumer);
      this.key = key;
      this.consumer = con;
    }
    this.key[this.length] = key;
    this.consumer[this.length] = consumer;
    this.length += 1;
  }
}

function checkInput(facilities: readonly AllocationFacility[], consumers: readonly AllocationConsumer[]): void {
  for (const f of facilities) {
    const ok =
      Number.isInteger(f.nominal) && f.nominal >= 0 && Number.isInteger(f.radius) && f.radius >= 0 &&
      (f.status !== 'working' || (Number.isInteger(f.effective) && f.effective >= 0));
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
  let maxRadius = 0;
  for (const f of facilities) maxRadius = Math.max(maxRadius, f.radius);
  // Pair keys `distance · F + facility` are 32-bit integers.
  if ((maxRadius + 1) * F > 0x7fffffff || C > 0x7fffffff) throw new RangeError('allocate: too many facilities and consumers');
  // Admissible pairs in the order consumers are visited: by consumer id, then facility id.
  const pairs = new Pairs();
  let maxDistance = 0;
  if (C > 0 && F > 0) {
    const buckets = bucketFacilities(facilities, consumers);
    const { cols, start, items } = buckets;
    // Facility geometry and state as flat integers: this loop is the hottest of a month close (P2-13).
    const geo = new Int32Array(F * 6);
    facilities.forEach((f, fi) => {
      geo.set([f.x, f.x + f.w - 1, f.y, f.y + f.h - 1, f.radius, f.status !== 'working' ? 0 : f.effective > 0 ? 2 : 1], fi * 6);
    });
    for (let ci = 0; ci < C; ci++) {
      const c = consumers[ci]!;
      const wants = c.road && c.demand > 0;
      const cx0 = c.x;
      const cx1 = c.x + c.w - 1;
      const cy0 = c.y;
      const cy1 = c.y + c.h - 1;
      const cell = Math.floor(cy0 / BUCKET) * cols + Math.floor(cx0 / BUCKET);
      let flags = 0;
      for (let p = start[cell]!; p < start[cell + 1]!; p++) {
        const fi = items[p]!;
        const g = fi * 6;
        const r = geo[g + 4]!;
        // footprintsDistance, inline.
        const dx = cx0 > geo[g + 1]! ? cx0 - geo[g + 1]! : geo[g]! > cx1 ? geo[g]! - cx1 : 0;
        if (dx > r) continue;
        const dy = cy0 > geo[g + 3]! ? cy0 - geo[g + 3]! : geo[g + 2]! > cy1 ? geo[g + 2]! - cy1 : 0;
        if (dy > r) continue;
        const d = dx > dy ? dx : dy;
        const state = geo[g + 5]!;
        if (state === 0) {
          flags |= IN_RANGE_DOWN;
          continue;
        }
        flags |= IN_RANGE_WORKING;
        if (wants && state === 2) {
          pairs.push(d * F + fi, ci);
          if (d > maxDistance) maxDistance = d;
        }
      }
      reach[ci] = flags;
    }
  }
  // Stable counting sort by (distance, facility): within one key the consumers stay in id order, so
  // the pairs go by distance, then facility id, then consumer id (GAME_DESIGN §3.2).
  const N = pairs.length;
  const offsets = new Int32Array((maxDistance + 1) * F + 1);
  for (let p = 0; p < N; p++) offsets[pairs.key[p]! + 1]! += 1;
  for (let k = 0; k + 1 < offsets.length; k++) offsets[k + 1]! += offsets[k]!;
  const orderFacility = new Int32Array(N);
  const orderConsumer = new Int32Array(N);
  for (let p = 0; p < N; p++) {
    const key = pairs.key[p]!;
    const at = offsets[key]!++;
    orderFacility[at] = key % F;
    orderConsumer[at] = pairs.consumer[p]!;
  }

  const left = new Float64Array(F);
  facilities.forEach((f, fi) => (left[fi] = f.status === 'working' ? f.effective : 0));
  const facilityServed = new Float64Array(F);
  const unmet = new Float64Array(C);
  consumers.forEach((c, ci) => (unmet[ci] = c.demand));
  for (let p = 0; p < N; p++) {
    const ci = orderConsumer[p]!;
    const fi = orderFacility[p]!;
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

/** Coverage maps of allocations already asked about: an allocation is never changed after `allocate`. */
const coverageMaps = new WeakMap<ServiceAllocation, ReadonlyMap<number, number>>();

/**
 * Effect coverage of every building with demand or reach, by id (monthly loops over many buildings:
 * one map instead of a search each). Buildings missing from the map have 0. Built once per allocation
 * and shared (P2-13): one month close reads the police and fire maps four times each.
 */
export function coverageMap(a: ServiceAllocation): ReadonlyMap<number, number> {
  const known = coverageMaps.get(a);
  if (known) return known;
  const map = new Map<number, number>();
  for (const c of a.consumers) map.set(c.id, c.coverage);
  for (const id of a.reached) map.set(id, 1);
  coverageMaps.set(a, map);
  return map;
}
