// Waste (GAME_DESIGN proto-2 §5, P2-05): generation by active R/C/I, recycling of the new flow,
// incineration, landfill intake and decomposition, with the city's mass kept exactly:
//   storedEnd = storedStart + generated − recycled − burned − decomposed
// where `stored` is every building backlog, street pile and landfill tile (`totalStoredMass`). Moving
// waste between those places (collection into a landfill, a demolished source leaving its backlog on
// the street, a merge) never changes the mass; nothing is lost to rounding (fixed-point remainders).
//
// No trucks or routes (P2-D06): a source is collected when it has road access to the network connected
// to the highway, any working plant or reachable landfill takes from any such source. Queues are fixed
// (§5.2): sources in building id order, then street piles in tile order; old backlog before the month's
// new waste; plants in id order; landfill tiles in tile order. Recycling takes only new waste; burning
// and landfills may take old backlog, which is how a city recovers after an overload.
//
// The month step (`wasteMonthly`, ARCHITECTURE §4 step 4) runs in the close as `wasteSystem` (P2-06);
// `wasteCapacities` and the effects of waste-effects.ts are pure and may run at any time.

import { BALANCE } from '../config/balance.ts';
import { kindsOfDepartment, placeableSpec } from '../config/civic.ts';
import type { WasteMassReport } from '../contracts.ts';
import type { ApplyContext } from '../rules/registry.ts';
import type { GameState } from '../state.ts';
import { isCivicKind, isZoneKey, ZoneType, type CivicKind, type TileIndex } from '../types.ts';
import { footprintTiles, stageKeyOf, type Building } from '../world/buildings.ts';
import { markTileDirty, type DirtySet } from '../world/chunks.ts';
import { addMass, addStreetWaste, totalStoredMass, type LandfillCell, type StreetWaste } from '../world/waste-store.ts';
import { adaptationScale } from './adaptation.ts';
import { effectiveCapacity } from './finance.ts';
import { hasRoadAccess } from './growth-rules.ts';
import { facilityStatus } from './services.ts';
import type { SimSystem } from './tick.ts';

const W = BALANCE.waste;
const FIXED = W.fixedPoint;

// ---------------------------------------------------------------- generation

/**
 * Milli-units an active R/C/I building generates a month: its capacity (residents or jobs) times
 * `generationMilli` of its zone. 0 for construction sites, abandoned buildings and other classes.
 */
export function generationMilliOf(b: Pick<Building, 'kind' | 'level' | 'w' | 'h' | 'state'>): number {
  if (b.state !== 'active' || !isZoneKey(b.kind)) return 0;
  return BALANCE.buildings.capacity[b.kind][stageKeyOf(b)] * W.generationMilli[b.kind];
}

/**
 * One month of generation into the building's own backlog: milli-units plus the carried remainder,
 * whole units to `waste`, the rest stays in `wasteRemainder` (< 1 unit), so a small house still makes
 * a unit every few months. `scale` 0..1 is the v1 adaptation ramp (GAME_DESIGN §6, hooked by P2-06).
 * Returns the whole units added.
 */
export function generateWaste(b: Building, scale = 1): number {
  const base = generationMilliOf(b);
  if (base === 0) return 0;
  const milli = scaledMilli(base, scale) + b.wasteRemainder;
  const units = Math.floor(milli / FIXED);
  b.wasteRemainder = milli - units * FIXED;
  b.waste = addMass(b.waste, units);
  return units;
}

/** Milli-units of a month's generation `base` at the adaptation ramp `scale` (one rounding, as `generateWaste`). */
function scaledMilli(base: number, scale: number): number {
  return scale === 1 ? base : Math.round(base * scale);
}

/**
 * Milli-units the city's active R/C/I generate in one month now, at the adaptation ramp `scale` (the
 * services window, P2-10): the sum of what `generateWaste` adds to each backlog before the remainders.
 */
export function cityGenerationMilli(state: GameState, scale = 1): number {
  let milli = 0;
  for (const b of state.buildings) {
    const base = generationMilliOf(b);
    if (base > 0) milli += scaledMilli(base, scale);
  }
  return milli;
}

/**
 * Waste on the street now — backlogs of buildings and piles — and the part nobody can collect: sources
 * without road access to the highway network, by the rule of `wasteMonthly` (P2-10).
 */
export function streetWaste(state: GameState): { total: number; unreachable: number } {
  let total = 0;
  let unreachable = 0;
  for (const b of state.buildings) {
    if (b.waste === 0) continue;
    total += b.waste;
    if (!hasRoadAccess(state, b)) unreachable += b.waste;
  }
  const { access } = state.world;
  for (const pile of state.waste.street) {
    total += pile.amount;
    if (access[pile.tile] !== 1) unreachable += pile.amount;
  }
  return { total, unreachable };
}

// ---------------------------------------------------------------- sources leaving

/**
 * A source building goes (bulldozer, the city clearing an abandoned lot, P2-06 fire damage that is
 * cleared later): its backlog stays as a street pile on its anchor tile, collected like any old backlog.
 * The remainder below one unit was never mass and is dropped. Call before or after `removeBuilding`
 * with the record; returns the units moved.
 */
export function releaseBacklog(state: GameState, b: Building, dirty?: DirtySet): number {
  const units = b.waste;
  b.waste = 0;
  b.wasteRemainder = 0;
  if (units === 0) return 0;
  const tile = b.y * state.world.width + b.x;
  addStreetWaste(state.waste, tile, units);
  if (dirty) markTileDirty(dirty, state.world, 'waste', tile);
  return units;
}

/**
 * Waste fields of a 2×2 that replaces `parts` (a merge): the backlogs add up — no mass created or
 * lost — and the generation remainders add up while below one unit (the excess, never yet mass, goes).
 */
export function mergedWaste(parts: readonly Pick<Building, 'waste' | 'wasteRemainder'>[]): Pick<Building, 'waste' | 'wasteRemainder'> {
  let waste = 0;
  let remainder = 0;
  for (const p of parts) {
    waste = addMass(waste, p.waste);
    remainder += p.wasteRemainder;
  }
  return { waste, wasteRemainder: Math.min(remainder, FIXED - 1) };
}

// ---------------------------------------------------------------- capacities

const WASTE_PLANTS: readonly CivicKind[] = kindsOfDepartment('waste');

/** A landfill tile's free room and the most it may take this month (0 without road access or funding). */
export interface LandfillIntake {
  tile: TileIndex;
  stored: number;
  free: number;
  /** min(free, intakePerTile × waste funding), 0 when the tile has no access to the network. */
  limit: number;
}

/** What the city can handle now (inspector, city summary, P2-06): pure, changes nothing. */
export interface WasteCapacities {
  /** Effective capacity of working recycling centers (the 40% share of the new flow is applied monthly). */
  recycling: number;
  /** Effective capacity of working incinerators. */
  incineration: number;
  /** Sum of the landfill tiles' month limits. */
  intake: number;
  landfillTiles: number;
  /** Units every landfill tile together may hold, hold now, and still could. */
  landfillCapacity: number;
  landfillStored: number;
  landfillFree: number;
  /** Landfill tiles without road access (they take nothing), and what they would take a month with one. */
  landfillNoRoad: number;
  landfillNoRoadIntake: number;
}

/** Recycling centers and incinerators with their status and effective capacity, in id order. */
export function wastePlants(state: GameState): { b: Building; working: boolean; effective: number }[] {
  const funding = state.economy.funding.waste;
  const out: { b: Building; working: boolean; effective: number }[] = [];
  for (const b of state.buildings) {
    if (!isCivicKind(b.kind) || !WASTE_PLANTS.includes(b.kind)) continue;
    const working = facilityStatus(state, b) === 'working';
    out.push({ b, working, effective: working ? effectiveCapacity(placeableSpec(b.kind).capacity, funding) : 0 });
  }
  return out;
}

/**
 * Every landfill tile in tile order with its contents, free room and month limit. A landfill needs
 * road access (the `access` layer: a road connected to the highway within reach), no power or water;
 * waste funding 0 stops intake (decomposition goes on).
 */
export function landfillIntakes(state: GameState): LandfillIntake[] {
  const { world, waste } = state;
  const { capacityPerTile, intakePerTile } = W.landfill;
  const perTile = effectiveCapacity(intakePerTile, state.economy.funding.waste);
  const out: LandfillIntake[] = [];
  let k = 0;
  for (let i = 0; i < world.zone.length; i++) {
    if (world.zone[i] !== ZoneType.Landfill) continue;
    while (k < waste.landfill.length && waste.landfill[k]!.tile < i) k++;
    const cell = waste.landfill[k];
    const stored = cell && cell.tile === i ? cell.stored : 0;
    const free = Math.max(0, capacityPerTile - stored);
    out.push({ tile: i, stored, free, limit: world.access[i] === 1 ? Math.min(free, perTile) : 0 });
  }
  return out;
}

export function wasteCapacities(state: GameState): WasteCapacities {
  let recycling = 0;
  let incineration = 0;
  for (const p of wastePlants(state)) {
    if (p.b.kind === 'recycling_center') recycling += p.effective;
    else incineration += p.effective;
  }
  const tiles = landfillIntakes(state);
  const perTile = effectiveCapacity(W.landfill.intakePerTile, state.economy.funding.waste);
  let intake = 0;
  let stored = 0;
  let free = 0;
  let noRoad = 0;
  let noRoadIntake = 0;
  for (const t of tiles) {
    intake += t.limit;
    stored += t.stored;
    free += t.free;
    if (state.world.access[t.tile] === 1) continue;
    noRoad += 1;
    noRoadIntake += Math.min(t.free, perTile);
  }
  return {
    recycling,
    incineration,
    intake,
    landfillTiles: tiles.length,
    landfillCapacity: tiles.length * W.landfill.capacityPerTile,
    landfillStored: stored,
    landfillFree: free,
    landfillNoRoad: noRoad,
    landfillNoRoadIntake: noRoadIntake,
  };
}

// ---------------------------------------------------------------- decomposition

/**
 * One month of decomposition of one landfill tile holding `stored` units with `remainder` milli-units
 * carried over: `decayPermille` of the contents in milli-units plus the remainder, whole units leave.
 * A tile that takes no waste this month (`taking` false: closed, or the flow does not reach it) loses at
 * least `decayMinPerTile` units (P2-D30, P2-D41) — then nothing is carried; a tile that takes waste loses
 * the share alone, so a working landfill fills. Never more than `stored`.
 */
export function landfillDecay(stored: number, remainder: number, taking = false): { units: number; remainder: number } {
  const milli = stored * W.landfill.decayPermille + remainder;
  const share = Math.floor(milli / FIXED);
  if (taking || share >= W.landfill.decayMinPerTile) return { units: Math.min(stored, share), remainder: milli - share * FIXED };
  return { units: Math.min(stored, W.landfill.decayMinPerTile), remainder: 0 };
}

/** A landfill tile at the start of the month's decomposition and the share it has lost. */
interface TileDecay {
  cell: LandfillCell;
  stored: number;
  remainder: number;
  share: number;
}

/**
 * The first half of a month's decomposition (before the intake, §5.2): every tile loses its share, as a
 * tile that takes waste does (`landfillDecay` with `taking`). Emptied tiles leave the list.
 */
function decayShares(state: GameState, dirty: DirtySet | undefined): { units: number; tiles: TileDecay[] } {
  const tiles: TileDecay[] = [];
  const kept: LandfillCell[] = [];
  let units = 0;
  for (const cell of state.waste.landfill) {
    const step = landfillDecay(cell.stored, cell.remainder, true);
    tiles.push({ cell, stored: cell.stored, remainder: cell.remainder, share: step.units });
    cell.remainder = step.remainder;
    cell.stored -= step.units;
    units += step.units;
    if (step.units > 0 && dirty) markTileDirty(dirty, state.world, 'waste', cell.tile);
    if (cell.stored > 0) kept.push(cell);
  }
  state.waste.landfill = kept;
  return { units, tiles };
}

/**
 * The second half (after the intake): a tile that took no waste this month decomposes by the idle rule
 * instead — `landfillDecay` of its contents at the start of the month without `taking`, so it loses the
 * rest up to the floor. Its new contents only came from that start (it took nothing), so the result is
 * one month of the idle rule. Emptied tiles leave the list. Returns the extra units.
 */
function decayIdleTiles(state: GameState, tiles: readonly TileDecay[], took: ReadonlySet<TileIndex>, dirty: DirtySet | undefined): number {
  let extra = 0;
  for (const t of tiles) {
    if (took.has(t.cell.tile) || t.cell.stored === 0) continue;
    const idle = landfillDecay(t.stored, t.remainder);
    const more = idle.units - t.share;
    t.cell.remainder = idle.remainder;
    if (more === 0) continue;
    t.cell.stored -= more;
    extra += more;
    if (dirty) markTileDirty(dirty, state.world, 'waste', t.cell.tile);
  }
  if (extra > 0) state.waste.landfill = state.waste.landfill.filter((c) => c.stored > 0);
  return extra;
}

const NO_TILES: ReadonlySet<TileIndex> = new Set();

/**
 * One month of decomposition of what the landfills already hold, with no intake in between: the tiles in
 * `taking` lose their share, every other tile follows the idle rule with the floor (`landfillDecay`). A
 * tile with no access or funding decomposes all the same. Emptied tiles leave the list. Returns the
 * units. The month step splits it around the intake (`wasteMonthly`).
 */
export function decomposeLandfills(state: GameState, dirty?: DirtySet, taking: ReadonlySet<TileIndex> = NO_TILES): number {
  const { units, tiles } = decayShares(state, dirty);
  return units + decayIdleTiles(state, tiles, taking, dirty);
}

// ---------------------------------------------------------------- the month

/** One place waste is collected from: a building's backlog or a street pile. */
interface Source {
  building: Building | null;
  pile: StreetWaste | null;
  /** Units at the start of the step (to mark what changed). */
  start: number;
  /** Backlog from before this month, and this month's generation still uncollected. */
  old: number;
  fresh: number;
  reachable: boolean;
}

/** Takes up to `limit` from the `part` of reachable sources in queue order; returns what it took. */
function takeFrom(sources: readonly Source[], part: 'old' | 'fresh', limit: number): number {
  let taken = 0;
  for (const s of sources) {
    if (taken >= limit) break;
    if (!s.reachable || s[part] === 0) continue;
    const t = Math.min(s[part], limit - taken);
    s[part] -= t;
    taken += t;
  }
  return taken;
}

/** Old backlog first, then new waste (§5.2). */
function takeQueue(sources: readonly Source[], limit: number): number {
  const old = takeFrom(sources, 'old', limit);
  return old + takeFrom(sources, 'fresh', limit - old);
}

export interface WasteMonthOptions {
  /** v1 adaptation ramp of generation, 0..1 (GAME_DESIGN §6); 1 for cities started under proto-2. */
  generationScale?: number;
}

function markFootprint(state: GameState, dirty: DirtySet | undefined, b: Building): void {
  if (dirty) for (const i of footprintTiles(state.world, b)) markTileDirty(dirty, state.world, 'waste', i);
}

/**
 * The waste step of the month close (ARCHITECTURE §4, step 4; GAME_DESIGN §5.2):
 * 1. landfills decompose what they held before — the share of the contents; a tile that ends up taking
 *    no waste this month loses at least the floor (`landfillDecay`, P2-D41), applied after step 5;
 * 2. active R/C/I generate into their backlogs;
 * 3. working recycling centers take new waste of reachable sources, at most `recycling.maxShare` of it
 *    and their effective capacity;
 * 4. working incinerators burn up to their effective capacity, old backlog first;
 * 5. reachable, funded landfill tiles take the rest up to their free room and intake, tile by tile.
 * Whatever is left stays on the street. Mutates backlogs, piles and landfill tiles; marks the `waste`
 * channel; returns the month's mass report. P2-06 calls it after the services step.
 */
export function wasteMonthly(state: GameState, ctx?: ApplyContext, options: WasteMonthOptions = {}): WasteMassReport {
  const dirty = ctx?.changes.dirty;
  const scale = options.generationScale ?? 1;
  const storedStart = totalStoredMass(state.buildings, state.waste);
  // Decomposition before the intake: the shares now, the idle tiles' floor once the intake is known.
  const decay = decayShares(state, dirty);

  const sources: Source[] = [];
  let generated = 0;
  for (const b of state.buildings) {
    const old = b.waste;
    const fresh = generateWaste(b, scale);
    generated += fresh;
    if (old + fresh > 0) sources.push({ building: b, pile: null, start: old, old, fresh, reachable: hasRoadAccess(state, b) });
  }
  const { access } = state.world;
  for (const pile of state.waste.street) sources.push({ building: null, pile, start: pile.amount, old: pile.amount, fresh: 0, reachable: access[pile.tile] === 1 });

  const caps = wasteCapacities(state);
  let newReachable = 0;
  for (const s of sources) if (s.reachable) newReachable += s.fresh;
  const recycled = takeFrom(sources, 'fresh', Math.min(caps.recycling, Math.floor(newReachable * W.recycling.maxShare)));
  const burned = takeQueue(sources, caps.incineration);

  const intakes = landfillIntakes(state);
  let intakeCapacity = 0;
  for (const t of intakes) intakeCapacity += t.limit;
  const landfilled = takeQueue(sources, intakeCapacity);
  const took = buryInLandfills(state, intakes, landfilled, dirty);
  const idleExtra = decayIdleTiles(state, decay.tiles, took, dirty);
  const decomposed = decay.units + idleExtra;

  let unprocessed = 0;
  let unreachable = 0;
  for (const s of sources) {
    const left = s.old + s.fresh;
    if (s.reachable) unprocessed += left;
    else unreachable += left;
    if (s.building) {
      if (s.start !== left) markFootprint(state, dirty, s.building);
      s.building.waste = left;
    } else if (s.pile) {
      if (s.start !== left && dirty) markTileDirty(dirty, state.world, 'waste', s.pile.tile);
      s.pile.amount = left;
    }
  }
  state.waste.street = state.waste.street.filter((p) => p.amount > 0);

  let landfill = 0;
  for (const c of state.waste.landfill) landfill += c.stored;
  let landfillFree = 0;
  for (const t of intakes) landfillFree += t.free;
  return {
    storedStart,
    generated,
    recycled,
    burned,
    decomposed,
    storedEnd: totalStoredMass(state.buildings, state.waste),
    street: unprocessed + unreachable,
    landfill,
    landfilled,
    // The idle tiles' floor came after the limits were read: their room grew by it.
    landfillFree: landfillFree - landfilled + idleExtra,
    intakeCapacity,
    recyclingCapacity: caps.recycling,
    incinerationCapacity: caps.incineration,
    unprocessed,
    unreachable,
  };
}

/**
 * Puts `amount` (≤ the sum of limits) into the landfill tiles in tile order, each up to its limit.
 * Returns the tiles that took some.
 */
function buryInLandfills(state: GameState, intakes: readonly LandfillIntake[], amount: number, dirty: DirtySet | undefined): Set<TileIndex> {
  const took = new Set<TileIndex>();
  if (amount === 0) return took;
  const cells = new Map(state.waste.landfill.map((c) => [c.tile, c]));
  let left = amount;
  for (const t of intakes) {
    if (left === 0) break;
    const put = Math.min(t.limit, left);
    if (put === 0) continue;
    left -= put;
    took.add(t.tile);
    const cell = cells.get(t.tile);
    if (cell) cell.stored = addMass(cell.stored, put);
    else cells.set(t.tile, { tile: t.tile, stored: put, remainder: 0 });
    if (dirty) markTileDirty(dirty, state.world, 'waste', t.tile);
  }
  if (left !== 0) throw new Error(`buryInLandfills: ${left} units over the intake limits`);
  state.waste.landfill = [...cells.values()].sort((a, b) => a.tile - b.tile);
  return took;
}

/**
 * Step 4 of the month close (ARCHITECTURE §4), after the services: generation follows the v1
 * adaptation ramp; the report goes to the close (`month.waste`) and out as a `wasteReport` event.
 */
export const wasteSystem: SimSystem = {
  name: 'waste',
  monthly: (state, ctx, month) => {
    const report = wasteMonthly(state, ctx, { generationScale: adaptationScale(state) });
    if (month) month.waste = report;
    ctx.events.push({ kind: 'wasteReport', report: { ...report } });
  },
};
