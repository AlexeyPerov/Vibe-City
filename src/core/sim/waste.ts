// Waste (GAME_DESIGN proto-3 §13, P3-09; proto-2 §5, P2-05): generation by active R/C/I, lowered by the `garbage`
// ordinances and by recycling centres; burning in waste-to-energy plants, which give power the next month; landfill
// intake and decomposition — with the city's mass kept exactly:
//   storedEnd = storedStart + generated − burned − decomposed
// where `stored` is every building backlog, street pile and landfill tile (`totalStoredMass`). Recycling is not a
// move of mass: it lowers what is generated, and the units it kept from being made are a line of their own in the
// report (`recycled`). Moving waste between places (collection into a landfill, a demolished source leaving its
// backlog on the street, a rebuild on a larger lot) never changes the mass; nothing is lost to rounding (fixed-point remainders).
//
// No trucks or routes (P2-D06): a source is collected when it has road access to the network connected to the
// highway; any working waste-to-energy plant or landfill tile with road access takes from any such source. Queues
// are fixed: sources in building id order, then street piles in tile order; old backlog before the month's new
// waste; plants in id order; landfill tiles in tile order. Whatever nobody takes stays on the street (GAME_DESIGN
// §13: overflow stays at its source).
//
// The month step (`wasteMonthly`, ARCHITECTURE proto-3 §5 step 4) is planned by a pure function (`planWasteMonth`)
// and then applied: the budget window, the forecast and the department view ask the plan what the coming close
// would collect (the collection fee, `collectionFeeUpkeep`) without touching the state.

import { BALANCE } from '../config/balance.ts';
import { burnsWaste, kindsOfDepartment, placeableSpec } from '../config/civic.ts';
import type { WasteMassReport } from '../contracts.ts';
import type { ApplyContext } from '../rules/registry.ts';
import type { GameState } from '../state.ts';
import { isCivicKind, isZoneKey, ZoneType, type CivicKind, type TileIndex } from '../types.ts';
import { footprintTiles, type Building } from '../world/buildings.ts';
import { capacityOf, type StagedBuilding } from './stages.ts';
import { markTileDirty, type DirtySet } from '../world/chunks.ts';
import { addMass, addStreetWaste, totalStoredMass, type LandfillCell, type StreetWaste } from '../world/waste-store.ts';
import { effectiveCapacity, type CloseFacts, type UpkeepItem } from './finance.ts';
import { fundingOf, strikeFactor } from './funding.ts';
import { hasRoadAccess } from './growth-rules.ts';
import { ordinanceFactor } from './ordinances.ts';
import { facilityStatus } from './services.ts';
import type { SimSystem } from './tick.ts';
import { recomputeUtilities } from './utilities.ts';

const W = BALANCE.waste;
const S = BALANCE.sanitation;
const L = S.landfill;
const FIXED = W.fixedPoint;

// ---------------------------------------------------------------- generation

/**
 * Milli-units an active R/C/I building makes a month before ordinances and recycling: its capacity (residents or
 * jobs) times `sanitation.generationMilli` of its zone (AP-07). 0 for construction sites, abandoned buildings and
 * other classes.
 */
export function baseGenerationMilli(b: StagedBuilding & Pick<Building, 'state'>): number {
  if (b.state !== 'active' || !isZoneKey(b.kind)) return 0;
  return capacityOf(b) * S.generationMilli[b.kind];
}

/** Milli-units a building makes a month at generation factor `factor` (`generationFactors`): rounded to whole milli-units. */
export function generationMilliOf(b: StagedBuilding & Pick<Building, 'state'>, factor = 1): number {
  const base = baseGenerationMilli(b);
  return base === 0 ? 0 : Math.round(base * factor);
}

/** Residents of the city now: active R buildings by their capacity (the population of `computeStats`). */
export function cityResidents(state: GameState): number {
  let residents = 0;
  for (const b of state.buildings) {
    if (b.state === 'active' && b.kind === 'R') residents += capacityOf(b);
  }
  return residents;
}

// ---------------------------------------------------------------- recycling

const RECYCLING: readonly CivicKind[] = kindsOfDepartment('waste').filter((k) => !burnsWaste(k));

/** What the city's recycling centres do now (GAME_DESIGN §13, BALANCE §16 P, X32). */
export interface RecyclingEffect {
  /** Recycling centres that work (finished, a road, power, waste funding above 0). */
  centres: number;
  /** Residents they serve together: `sanitation.recycling.residents` × funding / 100 each (AP-17, linear). */
  served: number;
  /** Residents of the city. */
  population: number;
  /** The share of the city's generation they take off: `share` × min(1, served / population), 0..`share`. */
  share: number;
}

/** The recycling share for `served` residents of `population` (0 without a centre; the whole share for an empty city). */
export function recyclingShare(served: number, population: number): number {
  if (served <= 0) return 0;
  if (population <= 0) return S.recycling.share;
  return S.recycling.share * Math.min(1, served / population);
}

export function recyclingEffect(state: GameState, population: number = cityResidents(state)): RecyclingEffect {
  let centres = 0;
  let served = 0;
  for (const p of wastePlants(state)) {
    if (!p.working || !RECYCLING.includes(p.b.kind as CivicKind)) continue;
    centres += 1;
    served += p.effective;
  }
  return { centres, served, population, share: recyclingShare(served, population) };
}

/** What multiplies every building's generation this month: the `garbage` ordinances and recycling. */
export interface GenerationFactors {
  /** `ordinanceFactor(state, 'garbage')`: Paper Reduction 0.90, Tire Recycling and Trash Presort 0.97 (BALANCE §7 E). */
  ordinances: number;
  recycling: RecyclingEffect;
  /** ordinances × (1 − recycling share). */
  factor: number;
}

export function generationFactors(state: GameState, population?: number): GenerationFactors {
  const ordinances = ordinanceFactor(state, 'garbage');
  const recycling = recyclingEffect(state, population);
  return { ordinances, recycling, factor: ordinances * (1 - recycling.share) };
}

/**
 * Milli-units the city's active R/C/I make in one month now, after the ordinances and recycling (the services
 * window, the city summary): the sum of what the month adds to the backlogs before the remainders.
 */
export function cityGenerationMilli(state: GameState, factor: number = generationFactors(state).factor): number {
  let milli = 0;
  for (const b of state.buildings) milli += generationMilliOf(b, factor);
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
 * Waste fields of a building that replaces `parts` (a rebuild on a larger lot, P5-02): the backlogs add up — no mass created or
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

// ---------------------------------------------------------------- plants and landfills

const WASTE_PLANTS: readonly CivicKind[] = kindsOfDepartment('waste');

/**
 * Recycling centres and waste-to-energy plants with their status and effective capacity, in id order: the
 * catalog capacity × funding, linear (AP-17) — residents a centre serves at waste funding, units a plant burns
 * a month at its own funding; 0 when it does not work.
 */
export function wastePlants(state: GameState): { b: Building; working: boolean; effective: number }[] {
  const out: { b: Building; working: boolean; effective: number }[] = [];
  for (const b of state.buildings) {
    if (!isCivicKind(b.kind) || !WASTE_PLANTS.includes(b.kind)) continue;
    const working = facilityStatus(state, b) === 'working';
    // A waste strike (P4-05) leaves 20 %: recycling serves and the waste-to-energy plant burns a fifth.
    out.push({ b, working, effective: working ? effectiveCapacity(placeableSpec(b.kind).capacity, fundingOf(state, b) * strikeFactor(state, 'waste')) : 0 });
  }
  return out;
}

/** A landfill tile's contents, free room and the most it may take this month (0 without road access or funding). */
export interface LandfillIntake {
  tile: TileIndex;
  stored: number;
  free: number;
  /** min(free, intakePerTile × waste funding), 0 when the tile has no access to the network. */
  limit: number;
}

/** What one landfill tile may take a month at waste funding `funding` (AP-23: `intakePerTile`, linear). */
export function landfillIntakePerTile(funding: number): number {
  return effectiveCapacity(L.intakePerTile, funding);
}

/**
 * Every landfill tile in tile order with its contents, free room and month limit. A landfill needs road access
 * (the `access` layer: a road connected to the highway within reach), no power or water; waste funding 0 stops
 * intake (decomposition goes on). `storedAfter`: contents to use instead of the stored ones (the month plan reads
 * the room left after decomposition).
 */
export function landfillIntakes(state: GameState, storedAfter?: ReadonlyMap<TileIndex, number>): LandfillIntake[] {
  const { world, waste } = state;
  // A waste strike (P4-05): the landfills take a fifth.
  const perTile = landfillIntakePerTile(state.economy.funding.waste * strikeFactor(state, 'waste'));
  const out: LandfillIntake[] = [];
  let k = 0;
  for (let i = 0; i < world.zone.length; i++) {
    if (world.zone[i] !== ZoneType.Landfill) continue;
    let stored: number;
    if (storedAfter) stored = storedAfter.get(i) ?? 0;
    else {
      while (k < waste.landfill.length && waste.landfill[k]!.tile < i) k++;
      const cell = waste.landfill[k];
      stored = cell && cell.tile === i ? cell.stored : 0;
    }
    const free = Math.max(0, L.capacityPerTile - stored);
    out.push({ tile: i, stored, free, limit: world.access[i] === 1 ? Math.min(free, perTile) : 0 });
  }
  return out;
}

/** What the city can handle now (inspector, city summary, services window): pure, changes nothing. */
export interface WasteCapacities {
  /** Recycling: the centres that work, the residents they serve and the share of generation they take off. */
  recycling: RecyclingEffect;
  /** Units a month the working waste-to-energy plants may burn (at their funding). */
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

export function wasteCapacities(state: GameState): WasteCapacities {
  let incineration = 0;
  for (const p of wastePlants(state)) if (burnsWaste(p.b.kind)) incineration += p.effective;
  const tiles = landfillIntakes(state);
  const perTile = landfillIntakePerTile(state.economy.funding.waste);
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
    recycling: recyclingEffect(state),
    incineration,
    intake,
    landfillTiles: tiles.length,
    landfillCapacity: tiles.length * L.capacityPerTile,
    landfillStored: stored,
    landfillFree: free,
    landfillNoRoad: noRoad,
    landfillNoRoadIntake: noRoadIntake,
  };
}

// ---------------------------------------------------------------- decomposition

/**
 * One month of decomposition of one landfill tile holding `stored` units with `remainder` milli-units carried
 * over (GAME_DESIGN §13, BALANCE §16 P): `decayPermille` (7 %) of the contents in milli-units plus the remainder,
 * whole units leave — but never more than `decayMaxPerTile` (15) a month: then nothing is carried. A full tile of
 * 300 loses 15, one of 100 loses 7. Never more than `stored`. Whether the tile takes waste this month does not
 * matter (proto-2's floor for idle tiles, P2-D30 / P2-D41, is gone).
 */
export function landfillDecay(stored: number, remainder: number): { units: number; remainder: number } {
  const milli = stored * L.decayPermille + remainder;
  const share = Math.floor(milli / FIXED);
  if (share > L.decayMaxPerTile) return { units: Math.min(stored, L.decayMaxPerTile), remainder: 0 };
  return { units: Math.min(stored, share), remainder: milli - share * FIXED };
}

/** One landfill tile's decomposition this month: the units it loses and the remainder it keeps. */
interface TileDecay {
  cell: LandfillCell;
  units: number;
  remainder: number;
}

function planDecay(state: GameState): TileDecay[] {
  return state.waste.landfill.map((cell) => ({ cell, ...landfillDecay(cell.stored, cell.remainder) }));
}

/** Applies decomposition to the tiles; emptied tiles leave the list. Returns the units. */
function applyDecay(state: GameState, decay: readonly TileDecay[], dirty: DirtySet | undefined): number {
  let units = 0;
  for (const d of decay) {
    d.cell.stored -= d.units;
    d.cell.remainder = d.remainder;
    units += d.units;
    if (d.units > 0 && dirty) markTileDirty(dirty, state.world, 'waste', d.cell.tile);
  }
  state.waste.landfill = state.waste.landfill.filter((c) => c.stored > 0);
  return units;
}

/**
 * One month of decomposition of what the landfills hold, with no intake (tests, the inspector's outlook): every
 * tile by `landfillDecay`, with or without road access or funding. Emptied tiles leave the list. Returns the units.
 */
export function decomposeLandfills(state: GameState, dirty?: DirtySet): number {
  return applyDecay(state, planDecay(state), dirty);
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

/** Old backlog first, then new waste. */
function takeQueue(sources: readonly Source[], limit: number): number {
  const old = takeFrom(sources, 'old', limit);
  return old + takeFrom(sources, 'fresh', limit - old);
}

/** A waste-to-energy plant in the month: what it may burn (0 when it does not work) and what it burnt. */
export interface BurnerMonth {
  b: Building;
  capacity: number;
  burned: number;
}

/**
 * What one month close of the waste step would do to the city now (GAME_DESIGN §13), computed without changing
 * anything: `wasteMonthly` applies it, the budget asks it what the close would collect.
 */
export interface WasteMonthPlan {
  storedStart: number;
  factors: GenerationFactors;
  /** Landfill tiles in list order: what each loses before the intake. */
  decay: TileDecay[];
  decomposed: number;
  /** By position in `state.buildings`: units each generates and its remainder after (unchanged when it makes none). */
  fresh: Int32Array;
  remainders: Int32Array;
  generated: number;
  /** Units recycling kept from being made (not mass). */
  recycled: number;
  /** Sources with what is left on them after burning and the landfills. */
  sources: Source[];
  /** Waste-to-energy plants in id order. */
  burners: BurnerMonth[];
  burned: number;
  /** Landfill tiles after decomposition, in tile order, and what each takes. */
  intakes: LandfillIntake[];
  put: Int32Array;
  landfilled: number;
}

/**
 * Plans the waste step of a month close (ARCHITECTURE proto-3 §5 step 4):
 * 1. landfills decompose what they held (`landfillDecay`: 7 % of a tile, at most 15);
 * 2. active R/C/I generate into their backlogs: base × the `garbage` ordinances × (1 − the recycling share), with
 *    the residents of `population` (the city now by default);
 * 3. working waste-to-energy plants burn up to their capacity in id order, old backlog first;
 * 4. landfill tiles with road access take the rest up to their free room and intake, tile by tile.
 * Whatever is left stays on the street.
 */
export function planWasteMonth(state: GameState, population?: number): WasteMonthPlan {
  const storedStart = totalStoredMass(state.buildings, state.waste);
  const decay = planDecay(state);
  let decomposed = 0;
  const after = new Map<TileIndex, number>();
  for (const d of decay) {
    decomposed += d.units;
    after.set(d.cell.tile, d.cell.stored - d.units);
  }

  const factors = generationFactors(state, population);
  const { buildings } = state;
  const fresh = new Int32Array(buildings.length);
  const remainders = new Int32Array(buildings.length);
  const sources: Source[] = [];
  let generated = 0;
  let recycledMilli = 0;
  for (let k = 0; k < buildings.length; k++) {
    const b = buildings[k]!;
    remainders[k] = b.wasteRemainder;
    const base = generationMilliOf(b, factors.factor);
    if (base > 0) {
      const milli = base + b.wasteRemainder;
      const units = Math.floor(milli / FIXED);
      fresh[k] = units;
      remainders[k] = milli - units * FIXED;
      generated += units;
      recycledMilli += generationMilliOf(b, factors.ordinances) - base;
    }
    const old = b.waste;
    // The backlog may not outgrow a saved column: an overflow is a programming error, never a silent loss.
    if (old + fresh[k]! > 0) sources.push({ building: b, pile: null, start: old, old, fresh: addMass(old, fresh[k]!) - old, reachable: hasRoadAccess(state, b) });
  }
  const { access } = state.world;
  for (const pile of state.waste.street) sources.push({ building: null, pile, start: pile.amount, old: pile.amount, fresh: 0, reachable: access[pile.tile] === 1 });

  const burners: BurnerMonth[] = [];
  let burned = 0;
  for (const p of wastePlants(state)) {
    if (!burnsWaste(p.b.kind)) continue;
    const took = p.effective > 0 ? takeQueue(sources, p.effective) : 0;
    burners.push({ b: p.b, capacity: p.effective, burned: took });
    burned += took;
  }

  const intakes = landfillIntakes(state, after);
  let intakeCapacity = 0;
  for (const t of intakes) intakeCapacity += t.limit;
  const landfilled = takeQueue(sources, intakeCapacity);
  const put = new Int32Array(intakes.length);
  let left = landfilled;
  for (let k = 0; k < intakes.length && left > 0; k++) {
    const n = Math.min(intakes[k]!.limit, left);
    put[k] = n;
    left -= n;
  }

  return {
    storedStart,
    factors,
    decay,
    decomposed,
    fresh,
    remainders,
    generated,
    recycled: Math.max(0, Math.round(recycledMilli / FIXED)),
    sources,
    burners,
    burned,
    intakes,
    put,
    landfilled,
  };
}

/** Units the coming month close would collect now — burnt or taken by landfills (the collection fee, the forecast). */
export function plannedCollection(state: GameState): number {
  const plan = planWasteMonth(state);
  return plan.burned + plan.landfilled;
}

/**
 * The collection fee (BALANCE §16 P «Pickup and Delivery»): `sanitation.collectionFee` (0.005) for every unit
 * collected, exact — it joins the waste line unrounded, the line is rounded once at the close (P3-D04, P3-D13).
 */
export function collectionFee(collected: number): number {
  return collected * S.collectionFee;
}

/**
 * The collection fee as an upkeep source of the waste line (finance.ts `UPKEEP_SOURCES`): at the month close what
 * the waste step of that close collected (`close.collected`); otherwise what the coming close would collect now
 * (`plannedCollection`: the budget window, the forecast, previews). A hoisted function declaration: finance.ts
 * lists it while this module may still be loading (the import cycle is safe, as with `ordinanceUpkeep`).
 */
export function collectionFeeUpkeep(state: GameState, add: (item: UpkeepItem) => void, close?: CloseFacts): void {
  const collected = close ? close.collected : plannedCollection(state);
  if (collected > 0) add({ line: 'waste', amount: collectionFee(collected) });
}

/** Power (MWh) a waste-to-energy plant gives next month for `burned` units (AP-16): 10 a unit, at most its output. */
export function burnerOutput(kind: CivicKind, burned: number): number {
  const most = placeableSpec(kind).output?.amount ?? 0;
  return Math.min(most, burned * S.burning.mwhPerUnit);
}

function markFootprint(state: GameState, dirty: DirtySet | undefined, b: Building): void {
  if (dirty) for (const i of footprintTiles(state.world, b)) markTileDirty(dirty, state.world, 'waste', i);
}

/**
 * The waste step of the month close (ARCHITECTURE proto-3 §5, step 4): plans the month (`planWasteMonth`) and
 * applies it — decomposition, generation, burning, landfill intake — then sets each waste-to-energy plant's
 * `output` for the next month from what it burnt (AP-16) and, when an output changed, recomputes the networks.
 * Mutates backlogs, piles and landfill tiles; marks the `waste` channel; returns the month's mass report.
 * `population`: the residents recycling serves (the city now by default).
 */
export function wasteMonthly(state: GameState, ctx?: ApplyContext, population?: number): WasteMassReport {
  const dirty = ctx?.changes.dirty;
  const plan = planWasteMonth(state, population);
  applyDecay(state, plan.decay, dirty);

  const { buildings } = state;
  for (let k = 0; k < buildings.length; k++) buildings[k]!.wasteRemainder = plan.remainders[k]!;
  let unprocessed = 0;
  let unreachable = 0;
  for (const s of plan.sources) {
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
  bury(state, plan, dirty);

  let outputChanged = false;
  for (const burner of plan.burners) {
    const output = burnerOutput(burner.b.kind as CivicKind, burner.burned);
    if (burner.b.output === output) continue;
    burner.b.output = output;
    outputChanged = true;
  }
  if (outputChanged) recomputeUtilities(state, dirty);

  let landfill = 0;
  for (const c of state.waste.landfill) landfill += c.stored;
  let landfillFree = 0;
  let intakeCapacity = 0;
  for (const t of plan.intakes) {
    landfillFree += t.free;
    intakeCapacity += t.limit;
  }
  let incinerationCapacity = 0;
  for (const b of plan.burners) incinerationCapacity += b.capacity;
  return {
    storedStart: plan.storedStart,
    generated: plan.generated,
    recycled: plan.recycled,
    burned: plan.burned,
    decomposed: plan.decomposed,
    storedEnd: totalStoredMass(state.buildings, state.waste),
    street: unprocessed + unreachable,
    landfill,
    landfilled: plan.landfilled,
    collected: plan.burned + plan.landfilled,
    landfillFree: landfillFree - plan.landfilled,
    intakeCapacity,
    incinerationCapacity,
    unprocessed,
    unreachable,
  };
}

/** Puts the planned intake into the landfill tiles (contents after decomposition), in tile order. */
function bury(state: GameState, plan: WasteMonthPlan, dirty: DirtySet | undefined): void {
  if (plan.landfilled === 0) return;
  const cells = new Map(state.waste.landfill.map((c) => [c.tile, c]));
  for (let k = 0; k < plan.intakes.length; k++) {
    const n = plan.put[k]!;
    if (n === 0) continue;
    const tile = plan.intakes[k]!.tile;
    const cell = cells.get(tile);
    if (cell) cell.stored = addMass(cell.stored, n);
    else cells.set(tile, { tile, stored: n, remainder: 0 });
    if (dirty) markTileDirty(dirty, state.world, 'waste', tile);
  }
  state.waste.landfill = [...cells.values()].sort((a, b) => a.tile - b.tile);
}

/**
 * Step 4 of the month close (ARCHITECTURE proto-3 §5), after the services: the report goes to the close
 * (`month.waste`: the economy step charges the collection fee from it) and out as a `wasteReport` event.
 */
export const wasteSystem: SimSystem = {
  name: 'waste',
  monthly: (state, ctx, month) => {
    const report = wasteMonthly(state, ctx);
    if (month) month.waste = report;
    ctx.events.push({ kind: 'wasteReport', report: { ...report } });
  },
};
