// Allocation of one service's limited places (GAME_DESIGN proto-2 §3.2, P2-04; proto-3 §12, P3-07). A pure
// function of plain lists — facilities with their status, places and radius, consumers with their demand —
// so the month close, the inspector, the preview and tests share one algorithm; services.ts builds the lists
// from the GameState. Only schools and health have places since proto-3 (police and fire: a coverage field).
//
// A pair facility–consumer is admissible when the facility works, the consumer has road access and
// demand, and the centre of the consumer's footprint lies within the facility's radius of the centre of its
// own (Euclidean, flat inside: BALANCE §21–§23; the coverage field measures from the centre the same way).
// Pairs are taken by distance, then facility id, then consumer id; each step gives min(places left, demand
// left), so a consumer is never served twice and nobody gets over 100% however many facilities reach it.
// Facilities far away do not help a consumer outside their radius, whatever places they have left.
//
// Distances are compared exactly: the squared distance between two centres in half tiles is a whole number
// (`centreDistance2`). Pairs are found through spatial buckets (ARCHITECTURE proto-2 §7): every bucket lists
// the facilities whose reach box touches it, and a consumer looks only at the facilities of its anchor's
// bucket, so the work grows with the consumers near facilities, not with consumers × facilities. Consumers are
// visited in id order and a bucket lists its facilities in id order, so two stable counting sorts — by
// facility, then by distance — put the pairs in the order of the rule without comparing them (P2-13, P2-D33).
//
// Every facility also learns its users (SC4 «grade = places / users», BALANCE §5, §21–§23): what it serves
// plus an equal share of what the consumers in its radius still lack among all the working facilities that
// reach them — the demand that would use it. A facility's grade 0–5 and the department's (`placesGrade`,
// `allocationGrade`) are what strikes of schools and health and the services window read (P3-07).

import type { ConsumerCoverage, CoverageGap, FacilityLoad, FacilityStatus, ServiceAllocation } from '../contracts.ts';
import { MAX_FOOTPRINT_SIDE, type ServiceKind } from '../types.ts';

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
  /** Catalog places at 100 % funding. */
  nominal: number;
  /**
   * Places at its staff funding, without the strike, while working (`servicePlaces`: the funding curve, may
   * exceed `nominal`); ignored (0) otherwise. The grade reads it: a strike does not crowd its own schools.
   */
  places: number;
  /** Places this month: `places` with the strike of its department while working; ignored (0) otherwise. */
  effective: number;
  /**
   * Radius in tiles, Euclidean from the centre of its footprint to the centre of a consumer's (≥ 0, may be
   * fractional: the catalog radius times the bus or ambulance funding curve, P3-07).
   */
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

/**
 * Squared Euclidean distance between the centres of two footprints, in half tiles: `4 · d²`, a whole number
 * (a centre lies on a tile centre or a tile corner), so equal distances compare exactly.
 */
export function centreDistance2(a: Footprint, b: Footprint): number {
  const dx = 2 * a.x + a.w - 2 * b.x - b.w;
  const dy = 2 * a.y + a.h - 2 * b.y - b.h;
  return dx * dx + dy * dy;
}

/** Euclidean distance between the centres of two footprints, in tiles. */
export function centreDistance(a: Footprint, b: Footprint): number {
  return Math.sqrt(centreDistance2(a, b)) / 2;
}

/** Slack of a radius comparison: a radius from a funding curve is snapped to millionths (`serviceRadius`). */
const RADIUS_SLACK = 1e-6;

/** `4 · r²` with the slack: a squared distance in half tiles (`centreDistance2`) is within radius `r` up to it. */
function reach2(radius: number): number {
  return 4 * radius * radius + RADIUS_SLACK;
}

/** Whether the centre of `b` lies within `radius` tiles of the centre of `a` (the reach of a facility at `a`). */
export function withinRadius(a: Footprint, b: Footprint, radius: number): boolean {
  return centreDistance2(a, b) <= reach2(radius);
}

/** Side of a spatial bucket, in tiles. */
const BUCKET = 8;
/** A consumer footprint is at most this many tiles wide or tall (an R/C/I lot, P5-02: up to 8×8). */
const MAX_SIDE = MAX_FOOTPRINT_SIDE;

/** Facilities grouped by the buckets their reach box overlaps (compressed rows: `start[k]..start[k + 1]`). */
interface Buckets {
  cols: number;
  rows: number;
  start: Int32Array;
  items: Int32Array;
}

/**
 * The bucket grid covers the consumer anchors (tile coordinates ≥ 0); a facility is listed in every bucket
 * its reach box overlaps — the box of anchors whose footprint centre may lie within its radius of its own
 * (a consumer's centre is half a tile to `MAX_SIDE / 2` tiles right of and below its anchor). Facilities
 * are given in id order, so every bucket lists them by id too.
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
    // Anchors a with |2a + side − (2x + w)| ≤ 2r for some side in 1..MAX_SIDE, in half tiles.
    const r2 = 2 * f.radius;
    const cx2 = 2 * f.x + f.w;
    const cy2 = 2 * f.y + f.h;
    boxes[4 * fi] = Math.max(0, Math.floor(Math.floor((cx2 - r2 - MAX_SIDE) / 2) / BUCKET));
    boxes[4 * fi + 1] = Math.max(0, Math.floor(Math.floor((cy2 - r2 - MAX_SIDE) / 2) / BUCKET));
    boxes[4 * fi + 2] = Math.min(cols - 1, Math.floor(Math.ceil((cx2 + r2) / 2) / BUCKET));
    boxes[4 * fi + 3] = Math.min(rows - 1, Math.floor(Math.ceil((cy2 + r2) / 2) / BUCKET));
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

/** A growable list of admissible pairs: squared distance in half tiles, facility and consumer positions. */
class Pairs {
  distance: Int32Array = new Int32Array(1024);
  facility: Int32Array = new Int32Array(1024);
  consumer: Int32Array = new Int32Array(1024);
  length = 0;

  push(distance: number, facility: number, consumer: number): void {
    if (this.length === this.distance.length) {
      const grow = (a: Int32Array): Int32Array => {
        const b = new Int32Array(a.length * 2);
        b.set(a);
        return b;
      };
      this.distance = grow(this.distance);
      this.facility = grow(this.facility);
      this.consumer = grow(this.consumer);
    }
    this.distance[this.length] = distance;
    this.facility[this.length] = facility;
    this.consumer[this.length] = consumer;
    this.length += 1;
  }
}

/** Positions 0..n − 1 stably sorted by `key[order[k]]` (0..`range` − 1): one counting-sort pass. */
function countingPass(order: Int32Array, key: Int32Array, range: number): Int32Array {
  const offsets = new Int32Array(range + 1);
  for (let k = 0; k < order.length; k++) offsets[key[order[k]!]! + 1]! += 1;
  for (let v = 0; v < range; v++) offsets[v + 1]! += offsets[v]!;
  const out = new Int32Array(order.length);
  for (let k = 0; k < order.length; k++) {
    const p = order[k]!;
    out[offsets[key[p]!]!++] = p;
  }
  return out;
}

function checkInput(facilities: readonly AllocationFacility[], consumers: readonly AllocationConsumer[]): void {
  for (const f of facilities) {
    const ok =
      Number.isInteger(f.nominal) && f.nominal >= 0 && Number.isFinite(f.radius) && f.radius >= 0 &&
      (f.status !== 'working' || (Number.isInteger(f.effective) && f.effective >= 0 && Number.isInteger(f.places) && f.places >= 0));
    if (!ok) throw new RangeError(`allocate: facility ${f.id} has bad places or a bad radius`);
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
 * Allocates the places of `facilities` to `consumers` (GAME_DESIGN §3.2, proto-3 §12). Input order does not
 * matter (both lists are taken by id); the result satisfies `allocationIssue`. Equal distances are settled by
 * facility id, then consumer id, so the same city always gives the same answer.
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
  // Admissible pairs in the order consumers are visited: by consumer id, then facility id.
  const pairs = new Pairs();
  let maxDistance = 0;
  if (C > 0 && F > 0) {
    const { cols, start, items } = bucketFacilities(facilities, consumers);
    // Facility geometry and state as flat numbers: this loop is the hottest of a month close (P2-13).
    // Per facility: centre ×2, reach in half tiles, `reach2`, working.
    const geo = new Float64Array(F * 5);
    facilities.forEach((f, fi) => {
      geo.set([2 * f.x + f.w, 2 * f.y + f.h, 2 * f.radius, reach2(f.radius), f.status === 'working' ? 1 : 0], fi * 5);
    });
    for (let ci = 0; ci < C; ci++) {
      const c = consumers[ci]!;
      const wants = c.road && c.demand > 0;
      const cx2 = 2 * c.x + c.w;
      const cy2 = 2 * c.y + c.h;
      const cell = Math.floor(c.y / BUCKET) * cols + Math.floor(c.x / BUCKET);
      let flags = 0;
      for (let p = start[cell]!; p < start[cell + 1]!; p++) {
        const fi = items[p]!;
        const g = fi * 5;
        const lim = geo[g + 2]!;
        const dx = cx2 - geo[g]!;
        if (dx > lim || -dx > lim) continue;
        const dy = cy2 - geo[g + 1]!;
        if (dy > lim || -dy > lim) continue;
        const d2 = dx * dx + dy * dy;
        if (d2 > geo[g + 3]!) continue;
        if (geo[g + 4]! === 0) {
          flags |= IN_RANGE_DOWN;
          continue;
        }
        flags |= IN_RANGE_WORKING;
        if (wants) {
          pairs.push(d2, fi, ci);
          if (d2 > maxDistance) maxDistance = d2;
        }
      }
      reach[ci] = flags;
    }
  }
  // Two stable counting sorts — by facility, then by distance: within one distance the pairs keep the
  // facility order and, within one facility, the consumer order (GAME_DESIGN §3.2).
  const N = pairs.length;
  let order: Int32Array = new Int32Array(N);
  for (let p = 0; p < N; p++) order[p] = p;
  if (N > 1) {
    order = countingPass(order, pairs.facility, F);
    order = countingPass(order, pairs.distance, maxDistance + 1);
  }

  const left = new Float64Array(F);
  facilities.forEach((f, fi) => (left[fi] = f.status === 'working' ? f.effective : 0));
  const facilityServed = new Float64Array(F);
  const unmet = new Float64Array(C);
  consumers.forEach((c, ci) => (unmet[ci] = c.demand));
  for (let k = 0; k < N; k++) {
    const p = order[k]!;
    const ci = pairs.consumer[p]!;
    const fi = pairs.facility[p]!;
    const give = Math.min(left[fi]!, unmet[ci]!);
    if (give <= 0) continue;
    left[fi]! -= give;
    unmet[ci]! -= give;
    facilityServed[fi]! += give;
  }

  // Users: what each facility serves plus an equal share of the demand still unmet in its radius among the
  // working facilities that reach it (all of them are full: one with places left would have served it).
  const users = Float64Array.from(facilityServed);
  const reachedBy = new Int32Array(C);
  for (let p = 0; p < N; p++) reachedBy[pairs.consumer[p]!]! += 1;
  for (let p = 0; p < N; p++) {
    const ci = pairs.consumer[p]!;
    if (unmet[ci]! > 0) users[pairs.facility[p]!]! += unmet[ci]! / reachedBy[ci]!;
  }

  const loads: FacilityLoad[] = facilities.map((f, fi) => ({
    id: f.id,
    status: f.status,
    nominal: f.nominal,
    places: f.status === 'working' ? f.places : 0,
    effective: f.status === 'working' ? f.effective : 0,
    served: facilityServed[fi]!,
    users: users[fi]!,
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

// ---------------------------------------------------------------- the places grade (P3-07)

/** The top of the places grade: a place for every user (SC4 shows 1–5 apples or doctors). */
export const GRADE_MAX = 5;

/**
 * The places grade 0..5 (BALANCE §5, §21–§23 P: «grade = places / users», 5 of 5 when every user has a
 * place, falling in proportion with overcrowding): `5 · min(1, places / users)`; 5 without users.
 */
export function placesGrade(places: number, users: number): number {
  return users <= 0 ? GRADE_MAX : GRADE_MAX * Math.min(1, places / users);
}

/** The grade of one facility (its places without the strike over its users); `null` unless it works. */
export function facilityGrade(f: Pick<FacilityLoad, 'status' | 'places' | 'users'>): number | null {
  return f.status === 'working' ? placesGrade(f.places, f.users) : null;
}

/** Places a department has, the users that want them and its grade. */
export interface PlacesLoad {
  /** Places of its working buildings at their funding, without the strike. */
  places: number;
  /** Users of its working buildings: the demand of the consumers with a road within reach of one. */
  users: number;
  /** `placesGrade(places, users)`. */
  grade: number;
}

/**
 * The department's grade from an allocation of its service (what a strike of schools or health reads,
 * GAME_DESIGN §3, and what the services window shows): the places of all its working buildings over all
 * their users. A strike does not lower it (places are counted without it); funding does.
 */
export function allocationGrade(a: Pick<ServiceAllocation, 'facilities'>): PlacesLoad {
  let places = 0;
  let users = 0;
  for (const f of a.facilities) {
    if (f.status !== 'working') continue;
    places += f.places;
    users += f.users;
  }
  return { places, users, grade: placesGrade(places, users) };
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
