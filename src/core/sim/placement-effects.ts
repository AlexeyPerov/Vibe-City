// What a placement would do to the city around it, before it is bought (UX review Medium 2, DECISIONS
// P2-D55): the pollution a power plant or an incinerator would add and the desirability it would cost
// the homes and shops nearby; the nuisance of new landfill tiles; the pollution of industry on new I
// lots (stage 1: the least it will be); how many more people a service building would serve; which home
// and shop lots a park would lift. Every number is a rule of the game applied to the city of the moment:
// - pollution: the month close's stamp (`stampSource` of `pollutionSourceOf` / `BURNER_POLLUTION`)
//   added to today's pollution layer, capped at `pollution.max`, times the tile's own pollution weight
//   (`pollutionTerm`): the source's own contribution from the next month close on, not a re-simulation
//   of the month (growth, other sources and the rounding of the layer are left as they are);
// - landfill nuisance: `landfillNuisanceAt` of the nearest landfill tile, with and without the new ones;
// - schools and health (P3-07): the allocation (`allocate`) of the service with the building added —
//   finished, working at the funding a new one starts with and today's strike, its radius from its centre at
//   its bus or ambulance funding — against the allocation without it: exact for the city of the moment,
//   including people a nearer building frees places for elsewhere;
// - police (P3-05): the police field with the station added (`plannedSource`) against the field now, and
//   the crime of every home it reaches with and without it (`homeCrime`, `suppressedCrime`: the rule of
//   `cityCrime`);
// - fire (P3-06): the fire field with the station added (its road access at the spot) against the field
//   now, and the chance to put out a fire (`extinguishChance`, the rule of the month's fires) of every
//   active R/C/I it reaches;
// - parks: `parkBonusAt` added to the bonuses of today's working parks, through `parkTerm` (cap, funding)
//   and the zone's share.
// Pure and read-only: no state, layer or RNG changes.

import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import type { ServiceAllocation } from '../contracts.ts';
import type { PlacementClearance } from '../rules/cmd-place.ts';
import type { GameState } from '../state.ts';
import { isAllocatedService, isZoneKey, ZoneType, zoneKeyOf, type AllocatedService, type PlaceableKind, type TileIndex } from '../types.ts';
import { footprintTiles, stageKeyOf } from '../world/buildings.ts';
import { summedArea } from '../world/summed-area.ts';
import { coverageField, footprintStrength, plannedSource, sourceBox, sourceStrengthAt, type CoverageSource } from './coverage-field.ts';
import { peopleOf } from './diagnostics.ts';
import { capacityOf } from './economy.ts';
import { extinguishChance } from './fires.ts';
import { pollutionSourceOf, pollutionTerm, stampSource, weightsKeyOf, type PollutionSource } from './fields.ts';
import { footprintDistance, isParkKind, parkBonusAt, parkShare, parkTerm, workingParks, type ParkBuilding, type ParkKind } from './parks.ts';
import { allocate, withinRadius, type AllocationConsumer, type AllocationFacility } from './service-allocation.ts';
import { serviceConsumers, serviceFacilities, servicePlaces, serviceRadius } from './services.ts';
import { homeCrime, suppressedCrime } from './social.ts';
import { landfillDistance, landfillNuisanceAt } from './social-field.ts';
import { initialFunding, strikeFactor } from './funding.ts';
import { ordinanceFactor } from './ordinances.ts';
import { BURNER_POLLUTION } from './waste-effects.ts';

/**
 * Desirability losses that count, in points of the tile's own weights: a tile is drawn and its lot
 * counted from the first value; the second and third start the stronger tints of the preview.
 */
export const HARM_BANDS = [1, 7, 21] as const;

/** Band of a loss of `HARM_BANDS[0]` or more: 0, 1 from `HARM_BANDS[1]`, 2 from `HARM_BANDS[2]`. */
export function harmBand(loss: number): 0 | 1 | 2 {
  return loss >= HARM_BANDS[2] ? 2 : loss >= HARM_BANDS[1] ? 1 : 0;
}

/** What a change would take off the desirability of the tiles around it (pollution or landfill nuisance). */
export interface DesirabilityHarm {
  /**
   * Tiles that would lose at least `HARM_BANDS[0]` points by their own zone's weights (no zone: R, what a
   * home would get there; industry: none), in index order. Tiles the change itself takes are left out.
   */
  tiles: TileIndex[];
  /** What each of `tiles` would lose, in desirability points (> 0; `harmBand` groups them). */
  losses: number[];
  /** R buildings (finished or being built) with a footprint tile among `tiles`, and the residents of the finished ones. */
  homes: number;
  residents: number;
  /** C buildings, likewise. */
  shops: number;
  /** Empty R and C lots among `tiles`. */
  lots: number;
  /** The largest loss on those homes, shops and lots, in whole points (rounded); 0 when there are none. */
  most: number;
}

/** A pollution source placed somewhere: its footprint and what it emits. */
export interface PlacedSource extends PollutionSource {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Inclusive tile box. */
interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function emptyHarm(): DesirabilityHarm {
  return { tiles: [], losses: [], homes: 0, residents: 0, shops: 0, lots: 0, most: 0 };
}

function maskOf(size: number, tiles: readonly TileIndex[]): Uint8Array | null {
  if (tiles.length === 0) return null;
  const mask = new Uint8Array(size);
  for (const i of tiles) mask[i] = 1;
  return mask;
}

/** The tiles of `box` losing at least the first band (`lossAt`, points ≥ 0), and the homes, shops and lots on them. */
function collectHarm(state: GameState, box: Box, lossAt: (i: TileIndex, x: number, y: number) => number, skip: Uint8Array | null): DesirabilityHarm {
  const { width, zone, building } = state.world;
  const harm = emptyHarm();
  const seen = new Set<number>();
  let most = 0;
  for (let y = box.y0; y <= box.y1; y++) {
    for (let x = box.x0; x <= box.x1; x++) {
      const i = y * width + x;
      if (skip && skip[i] === 1) continue;
      const loss = lossAt(i, x, y);
      if (!(loss >= HARM_BANDS[0])) continue;
      harm.tiles.push(i);
      harm.losses.push(loss);
      const code = zone[i];
      if (code !== ZoneType.R && code !== ZoneType.C) continue;
      const id = building[i] ?? 0;
      if (id === 0) {
        harm.lots += 1;
        most = Math.max(most, loss);
        continue;
      }
      const b = state.buildingIndex.get(id);
      if (!b || b.state === 'abandoned' || (b.kind !== 'R' && b.kind !== 'C')) continue;
      most = Math.max(most, loss);
      if (seen.has(id)) continue;
      seen.add(id);
      if (b.kind === 'R') {
        harm.homes += 1;
        harm.residents += peopleOf(b);
      } else harm.shops += 1;
    }
  }
  harm.most = Math.round(most);
  return harm;
}

/**
 * What `sources` would add to the pollution of the tiles around them and the desirability that costs:
 * their stamps over today's layer, capped at `pollution.max`, times each tile's pollution weight.
 * `skip`: tiles the change itself takes (the footprint, buildings it replaces) — not counted.
 */
export function pollutionHarm(state: GameState, sources: readonly PlacedSource[], skip: readonly TileIndex[] = []): DesirabilityHarm {
  if (sources.length === 0) return emptyHarm();
  const { world } = state;
  const { width, height, pollution, zone } = world;
  const acc = new Float64Array(width * height);
  const box: Box = { x0: width, y0: height, x1: -1, y1: -1 };
  for (const s of sources) {
    stampSource(world, acc, s, s);
    const reach = Math.ceil(s.radius);
    box.x0 = Math.min(box.x0, s.x - reach);
    box.y0 = Math.min(box.y0, s.y - reach);
    box.x1 = Math.max(box.x1, s.x + s.w - 1 + reach);
    box.y1 = Math.max(box.y1, s.y + s.h - 1 + reach);
  }
  const clipped = { x0: Math.max(0, box.x0), y0: Math.max(0, box.y0), x1: Math.min(width - 1, box.x1), y1: Math.min(height - 1, box.y1) };
  const max = BALANCE.pollution.max;
  return collectHarm(
    state,
    clipped,
    (i) => {
      const add = acc[i] ?? 0;
      if (add <= 0) return 0;
      return -pollutionTerm(zone[i] ?? 0, Math.min(max - (pollution[i] ?? 0), add));
    },
    maskOf(width * height, skip),
  );
}

/** What a placed kind emits once it stands (and works, for the waste plant); `null` for kinds that do not pollute. */
export function placedPollution(kind: PlaceableKind): PollutionSource | null {
  if (burnsWaste(kind)) return BURNER_POLLUTION;
  const { w, h } = placeableSpec(kind);
  return pollutionSourceOf({ kind, level: 1, w, h, state: 'active' });
}

/** A waste plant that pollutes only while it works (burns): the waste-to-energy plant. */
function burnsWaste(kind: PlaceableKind): boolean {
  const spec = placeableSpec(kind);
  return spec.role === 'waste' && spec.pollution !== null;
}

/**
 * What industry on new I lots would pollute once it stands — each lot a stage-1 building, the least an
 * industrial lot emits (stages 2, 3 and 2×2 emit more): `lots` that are not industrial yet.
 */
export function industryHarm(state: GameState, lots: readonly TileIndex[]): DesirabilityHarm {
  const source = pollutionSourceOf({ kind: 'I', level: 1, w: 1, h: 1, state: 'active' });
  const { width, zone } = state.world;
  const fresh = lots.filter((i) => zone[i] !== ZoneType.I);
  if (!source || fresh.length === 0) return emptyHarm();
  const sources = fresh.map((i) => ({ x: i % width, y: Math.floor(i / width), w: 1, h: 1, ...source }));
  return pollutionHarm(state, sources, lots);
}

/**
 * The nuisance new landfill `tiles` would add to the desirability around them: the landfill term of the
 * nearest landfill tile with them against without them (R and C, and bare land as R).
 */
export function landfillHarm(state: GameState, tiles: readonly TileIndex[]): DesirabilityHarm {
  if (tiles.length === 0) return emptyHarm();
  const { world } = state;
  const { width, height, zone } = world;
  const size = width * height;
  const fresh = new Uint8Array(size);
  const box: Box = { x0: width, y0: height, x1: -1, y1: -1 };
  for (const i of tiles) {
    fresh[i] = 1;
    const x = i % width;
    const y = (i - x) / width;
    box.x0 = Math.min(box.x0, x);
    box.y0 = Math.min(box.y0, y);
    box.x1 = Math.max(box.x1, x);
    box.y1 = Math.max(box.y1, y);
  }
  let old: Uint8Array | null = null;
  for (let i = 0; i < size; i++) if (zone[i] === ZoneType.Landfill) (old ??= new Uint8Array(size))[i] = 1;
  const freshTable = summedArea(width, height, fresh);
  const oldTable = old ? summedArea(width, height, old) : null;
  const r = BALANCE.waste.landfill.desirability.radius;
  const clipped = { x0: Math.max(0, box.x0 - r), y0: Math.max(0, box.y0 - r), x1: Math.min(width - 1, box.x1 + r), y1: Math.min(height - 1, box.y1 + r) };
  return collectHarm(
    state,
    clipped,
    (i, x, y) => {
      const key = weightsKeyOf(zone[i] ?? 0);
      const before = oldTable ? landfillDistance(oldTable, x, y) : -1;
      const near = landfillDistance(freshTable, x, y);
      const after = before < 0 ? near : near < 0 ? before : Math.min(before, near);
      return landfillNuisanceAt(key, before) - landfillNuisanceAt(key, after);
    },
    fresh,
  );
}

// ---------------------------------------------------------------- services

/** One allocated service of the city now, prepared once for any number of hypothetical buildings. */
export interface ServiceBase {
  service: AllocatedService;
  facilities: AllocationFacility[];
  /** Every active R/C/I with its demand of the service (`serviceConsumers`), in id order. */
  consumers: AllocationConsumer[];
  allocation: ServiceAllocation;
  /** What each of `consumers` is served now (same order). */
  served: Float64Array;
}

export function serviceBase(state: GameState, service: AllocatedService): ServiceBase {
  const facilities = serviceFacilities(state, service);
  const consumers = serviceConsumers(state, service);
  const allocation = allocate(service, facilities, consumers);
  const served = new Float64Array(consumers.length);
  const covered = allocation.consumers;
  let k = 0;
  consumers.forEach((c, ci) => {
    while (k < covered.length && covered[k]!.id < c.id) k++;
    if (covered[k]?.id === c.id) served[ci] = covered[k]!.served;
  });
  return { service, facilities, consumers, allocation, served };
}

/** What a building of an allocated service would add to its service if it stood finished and working at a spot now. */
export interface ServiceGain {
  service: AllocatedService;
  /** Its places this month at the funding a new one starts with and today's strike (`servicePlaces`). */
  capacity: number;
  /** Its radius at the bus or ambulance funding a new one starts with, tiles from its centre (`serviceRadius`). */
  radius: number;
  /**
   * Units the city would serve more (served with it − served without it): those it reaches that go short
   * now, and people elsewhere a station it relieves can now take. 0 when everyone it reaches is served.
   */
  gain: number;
  /** Units it would serve itself; more than `gain` when it takes over people another station serves now. */
  served: number;
  /** Demand of the consumers with a road within its radius, and what of it goes unserved now (the inspector's numbers). */
  demandInReach: number;
  unservedInReach: number;
}

/**
 * `kind` (a school or health building) with its top-left tile at (x, y), as if finished and working at the
 * funding a new one starts with (staff and buses or ambulances, `initialFunding`) and today's strike of its
 * department: the service's allocation with it against the allocation now. `replaced`: ids of R/C/I
 * buildings it takes down (Shift) — they are gone. `base`: `serviceBase` of the moment, when the caller
 * keeps one. `null` for kinds without places.
 */
export function serviceGain(
  state: GameState,
  kind: PlaceableKind,
  x: number,
  y: number,
  base?: ServiceBase,
  replaced: readonly number[] = [],
): ServiceGain | null {
  const spec = placeableSpec(kind);
  const service = spec.service;
  if (!service || !isAllocatedService(service)) return null;
  const b = base ?? serviceBase(state, service);
  const start = initialFunding(state.economy.funding, kind);
  const radius = serviceRadius(kind, start.fleetFunding);
  const facility: AllocationFacility = {
    id: state.nextBuildingId,
    x,
    y,
    w: spec.w,
    h: spec.h,
    status: 'working',
    nominal: spec.places,
    places: servicePlaces(kind, start.funding),
    effective: servicePlaces(kind, start.funding, strikeFactor(state, service)),
    radius,
  };
  const gone = replaced.length > 0 ? new Set(replaced) : null;
  let before = b.allocation.served;
  let demandInReach = 0;
  let unservedInReach = 0;
  b.consumers.forEach((c, ci) => {
    if (gone?.has(c.id)) {
      before -= b.served[ci]!;
      return;
    }
    if (!c.road || c.demand === 0 || !withinRadius(facility, c, radius)) return;
    demandInReach += c.demand;
    unservedInReach += c.demand - b.served[ci]!;
  });
  const consumers = gone ? b.consumers.filter((c) => !gone.has(c.id)) : b.consumers;
  const after = allocate(service, [...b.facilities, facility], consumers);
  const own = after.facilities.find((f) => f.id === facility.id)?.served ?? 0;
  return {
    service,
    capacity: facility.effective,
    radius: Math.round(radius * 10) / 10,
    gain: after.served - before,
    served: own,
    demandInReach,
    unservedInReach,
  };
}

// ---------------------------------------------------------------- police (P3-05)

/** What a police building would do if it stood finished and working at a spot now: its field and the crime of the homes it reaches. */
export interface PoliceGain {
  /** Strength at its centre and its radius in tiles (Euclidean from the centre) at today's funding and strike. */
  strength: number;
  radius: number;
  /** The station as a source of the police field (`null` at 0 % funding): the field with it is `withStations`. */
  source: CoverageSource | null;
  /** Active homes whose police strength would rise. */
  inReach: number;
  /** Of them, homes whose crime would fall, their residents, the largest fall and the mean fall over them (points). */
  homes: number;
  residents: number;
  most: number;
  mean: number;
}

/**
 * `kind` (a police building) with its top-left tile at (x, y), as if finished and working at the funding
 * a new one starts with: the police field with it against the field now, and the crime of every active
 * home it reaches with and without it — the rule of `cityCrime` (crime of homes does not depend on the
 * field elsewhere). `replaced`: ids of buildings it takes down (Shift) — they are left out.
 */
export function policeGain(state: GameState, kind: PlaceableKind, x: number, y: number, replaced: readonly number[] = []): PoliceGain {
  const spec = placeableSpec(kind);
  if (spec.service !== 'police') throw new TypeError(`policeGain: a ${kind} is not a police building`);
  const source = plannedSource(state, { kind, x, y, funding: initialFunding(state.economy.funding, kind).funding });
  const gain: PoliceGain = { strength: source?.strength ?? 0, radius: source?.radius ?? 0, source, inReach: 0, homes: 0, residents: 0, most: 0, mean: 0 };
  if (!source) return gain;
  const field = coverageField(state, 'police');
  const { width, height } = state.world;
  const box = sourceBox(source, width, height);
  const gone = replaced.length > 0 ? new Set(replaced) : null;
  const ordinance = ordinanceFactor(state, 'crime');
  const { unemployment } = state.stats;
  let falls = 0;
  for (const b of state.buildings) {
    if (b.state !== 'active' || b.kind !== 'R' || gone?.has(b.id)) continue;
    if (b.x > box.x1 || b.y > box.y1 || b.x + b.w - 1 < box.x0 || b.y + b.h - 1 < box.y0) continue;
    let added = 0;
    for (let ty = b.y; ty < b.y + b.h; ty++) for (let tx = b.x; tx < b.x + b.w; tx++) added += sourceStrengthAt(source, tx, ty);
    if (!(added > 0)) continue;
    gain.inReach += 1;
    const before = footprintStrength(field, b);
    const raw = homeCrime(b.education, unemployment, ordinance);
    const drop = suppressedCrime(raw, before) - suppressedCrime(raw, before + added / (b.w * b.h));
    if (drop <= 0) continue;
    gain.homes += 1;
    gain.residents += capacityOf('R', stageKeyOf(b));
    gain.most = Math.max(gain.most, drop);
    falls += drop;
  }
  gain.mean = gain.homes > 0 ? falls / gain.homes : 0;
  return gain;
}

// ---------------------------------------------------------------- fire (P3-06)

/** What a fire station would do if it stood finished and working at a spot now: its field and the fires it would put out. */
export interface FireGain {
  /** Strength at its centre and its radius in tiles (Euclidean from the centre) at today's funding, strike and road. */
  strength: number;
  radius: number;
  /** The station as a source of the fire field (`null` at 0 % funding): the field with it is `withStations`. */
  source: CoverageSource | null;
  /** Active R/C/I whose fire strength would rise. */
  inReach: number;
  /** Of them, buildings whose chance to have a fire put out would rise, and their residents and jobs. */
  buildings: number;
  people: number;
  /** Of them, buildings it brings into fire cover (strength from below `fire.covered` to at least it). */
  covered: number;
  /** The largest rise of that chance, percentage points (whole). */
  most: number;
}

/**
 * `kind` (a fire station) with its top-left tile at (x, y), as if finished and working at the funding a new
 * one starts with, its road access at the spot: the fire field with it against the field now, and the
 * chance to put out a fire (`extinguishChance`) of every active R/C/I it reaches with and without it.
 * `replaced`: ids of buildings it takes down (Shift) — they are left out.
 */
export function fireGain(state: GameState, kind: PlaceableKind, x: number, y: number, replaced: readonly number[] = []): FireGain {
  const spec = placeableSpec(kind);
  if (spec.service !== 'fire') throw new TypeError(`fireGain: a ${kind} is not a fire station`);
  const source = plannedSource(state, { kind, x, y, funding: initialFunding(state.economy.funding, kind).funding });
  const gain: FireGain = { strength: source?.strength ?? 0, radius: source?.radius ?? 0, source, inReach: 0, buildings: 0, people: 0, covered: 0, most: 0 };
  if (!source) return gain;
  const field = coverageField(state, 'fire');
  const { width, height } = state.world;
  const box = sourceBox(source, width, height);
  const gone = replaced.length > 0 ? new Set(replaced) : null;
  const cover = BALANCE.fire.covered;
  let most = 0;
  for (const b of state.buildings) {
    if (b.state !== 'active' || !isZoneKey(b.kind) || gone?.has(b.id)) continue;
    if (b.x > box.x1 || b.y > box.y1 || b.x + b.w - 1 < box.x0 || b.y + b.h - 1 < box.y0) continue;
    let added = 0;
    for (let ty = b.y; ty < b.y + b.h; ty++) for (let tx = b.x; tx < b.x + b.w; tx++) added += sourceStrengthAt(source, tx, ty);
    if (!(added > 0)) continue;
    gain.inReach += 1;
    const before = footprintStrength(field, b);
    const after = before + added / (b.w * b.h);
    const rise = extinguishChance(after) - extinguishChance(before);
    if (before < cover && after >= cover) gain.covered += 1;
    if (!(rise > 1e-12)) continue;
    gain.buildings += 1;
    gain.people += capacityOf(b.kind, stageKeyOf(b));
    most = Math.max(most, rise);
  }
  gain.most = Math.round(most * 100);
  return gain;
}

// ---------------------------------------------------------------- parks

/** What a park or plaza would add to the home and shop lots around it if it stood working now. */
export interface ParkLift {
  radius: number;
  /** R and C lots (built or not) within its reach, the footprint aside (as `parkDiagnostics.lots`). */
  lots: number;
  /** Of them, lots whose park term would rise at today's parks funding, and the largest rise in whole points. */
  lifted: number;
  most: number;
  /** Lots in reach that would gain nothing because the parks around them already give the cap. */
  capped: number;
}

/** `kind` with its top-left tile at (x, y): the park term of every R/C lot it reaches, with it and without it. */
export function parkLift(state: GameState, kind: ParkKind, x: number, y: number, parks: readonly ParkBuilding[] = workingParks(state)): ParkLift {
  const spec = placeableSpec(kind);
  const r = spec.reach;
  const { width, height, zone } = state.world;
  const funding = state.economy.funding.parks;
  const self = { x, y, w: spec.w, h: spec.h };
  const lift: ParkLift = { radius: r, lots: 0, lifted: 0, most: 0, capped: 0 };
  let most = 0;
  for (let ty = Math.max(0, y - r); ty <= Math.min(height - 1, y + spec.h - 1 + r); ty++) {
    for (let tx = Math.max(0, x - r); tx <= Math.min(width - 1, x + spec.w - 1 + r); tx++) {
      const key = zoneKeyOf(zone[ty * width + tx] ?? 0);
      if (key !== 'R' && key !== 'C') continue;
      const d = footprintDistance(self, tx, ty);
      const bonus = d === 0 ? 0 : parkBonusAt(kind, d);
      if (bonus <= 0) continue;
      lift.lots += 1;
      let sum = 0;
      for (const p of parks) sum += parkBonusAt(p.kind, footprintDistance(p, tx, ty));
      const share = parkShare(key);
      const gain = (parkTerm(sum + bonus, funding) - parkTerm(sum, funding)) * share;
      if (gain > 0) {
        lift.lifted += 1;
        most = Math.max(most, gain);
      } else if (funding > 0 && share > 0) lift.capped += 1;
    }
  }
  lift.most = Math.round(most);
  return lift;
}

// ---------------------------------------------------------------- placements

/** What a placed building would do to the city around it (the tool preview's effect line). */
export type PlacementEffect =
  /** A power plant or an incinerator; `whileWorking`: it pollutes only while it works (the incinerator). */
  | { type: 'pollution'; harm: DesirabilityHarm; whileWorking: boolean }
  | { type: 'service'; gain: ServiceGain }
  | { type: 'police'; gain: PoliceGain }
  | { type: 'fire'; gain: FireGain }
  | { type: 'park'; lift: ParkLift };

/** What the caller already has of the moment (the tool preview keeps these per city revision). */
export interface EffectContext {
  /** What a placement with `replace` takes down (`PlacementClearance`): those buildings are gone. */
  replaced?: Pick<PlacementClearance, 'buildings' | 'demolished'> | null;
  serviceBase?: (service: AllocatedService) => ServiceBase;
  parks?: () => readonly ParkBuilding[];
}

/** What `kind` placed with its top-left tile at (x, y) would do around it; `null` for kinds without such an effect. */
export function placementEffect(state: GameState, kind: PlaceableKind, x: number, y: number, ctx: EffectContext = {}): PlacementEffect | null {
  const spec = placeableSpec(kind);
  const source = placedPollution(kind);
  if (source) {
    const skip = [...footprintTiles(state.world, { x, y, w: spec.w, h: spec.h }), ...(ctx.replaced?.demolished ?? [])];
    const harm = pollutionHarm(state, [{ x, y, w: spec.w, h: spec.h, ...source }], skip);
    return { type: 'pollution', harm, whileWorking: burnsWaste(kind) };
  }
  if (spec.service === 'police') return { type: 'police', gain: policeGain(state, kind, x, y, ctx.replaced?.buildings ?? []) };
  if (spec.service === 'fire') return { type: 'fire', gain: fireGain(state, kind, x, y, ctx.replaced?.buildings ?? []) };
  if (spec.service && isAllocatedService(spec.service)) {
    const gain = serviceGain(state, kind, x, y, ctx.serviceBase?.(spec.service), ctx.replaced?.buildings ?? []);
    return gain ? { type: 'service', gain } : null;
  }
  if (isParkKind(kind)) return { type: 'park', lift: parkLift(state, kind, x, y, ctx.parks?.()) };
  return null;
}
