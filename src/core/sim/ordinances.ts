// Ordinances (GAME_DESIGN proto-3 §6, P3-04): the catalog of the 16 ordinances (Tourism Promotion since P5-04), when
// one may be enacted, what it costs and what it multiplies. The numbers are `BALANCE.ordinances` (SC4 game files, research 02).
//
// - Availability: none in the city's first month (month index 0, every city starts at tick 0); after it an
//   ordinance whose `requires` lists buildings needs each of them finished (DECISIONS P3-D16). An enacted
//   ordinance stays in force when its building is gone, as in SC4.
// - Money: a one-off price to enact and to repeal (a capital outflow, charged by the command like any
//   paid command), and a monthly price `constant + rate × base` that joins the `ordinances` expense line
//   exactly and is rounded with the line once at the month close (P3-D04, `ordinanceUpkeep`). Gambling
//   brings `income` instead (the `gambling` income line of the ledger and the report).
// - Effects: `ordinanceFactor(state, effect)` — the product of the multipliers of the ordinances in force;
//   `ordinanceDemandFactors(state, type)` — those of a developer type's demand (P5-04: by type, Tourism Promotion).
//   The systems read it at the month close (P3-11 connects them), so an ordinance acts from the first close
//   after it is enacted and stops at the first close after it is repealed — like its price.
//
// finance.ts lists `ordinanceUpkeep` among its upkeep sources and this module reads building upkeep from
// finance.ts: the cycle is safe because neither module touches the other's exports while it loads
// (`ordinanceUpkeep` is a hoisted function declaration).

import { BALANCE } from '../config/balance.ts';
import { catalogSpec } from '../config/civic.ts';
import type { GameState } from '../state.ts';
import { ORDINANCE_IDS, ZoneType, type DeveloperType, type OrdinanceId } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { capacityOf } from './stages.ts';
import { monthIndexOf } from './clock.ts';
import { buildingUpkeepOf, roundMoney, type UpkeepItem } from './finance.ts';

/** What an ordinance multiplies (GAME_DESIGN §6); the owner system reads its factor (P3-11). */
export type OrdinanceEffect =
  /** Crime of housing (P3-05). */
  | 'crime'
  /** Flammability of buildings (P3-06). */
  | 'flammability'
  /** Air pollution of every source (P3-08). */
  | 'airPollution'
  /**
   * Air pollution of waste handling (Landfill Gas Recovery): the files give it to landfills, which have no air (X39,
   * P3-09), so it scales the waste plants' air (`airFactors`, P3-10, DECISIONS P3-D22).
   */
  | 'landfillAir'
  /** Waste generation (P3-09). */
  | 'garbage'
  /** Power consumption (P3-10). */
  | 'power'
  /** Water consumption (P3-10). */
  | 'water'
  /** The health target of housing (P3-07, AP-15). */
  | 'healthTarget';

export const ORDINANCE_EFFECTS: readonly OrdinanceEffect[] = [
  'crime',
  'flammability',
  'airPollution',
  'landfillAir',
  'garbage',
  'power',
  'water',
  'healthTarget',
];

/**
 * What the monthly rate of an ordinance is per: the city's residents, or a § of the month's expense of a
 * group of buildings at their funding — `health` (clinics and medical centres), `parks`, `recycling`
 * (recycling centres).
 */
export type OrdinanceBase = 'residents' | 'health' | 'parks' | 'recycling';

/** A building the city must have, finished, to enact an ordinance (a landfill: any landfill tile). */
export type OrdinanceRequirement = 'police' | 'park' | 'landfill' | 'gas_plant' | 'recycling_center';
export const ORDINANCE_REQUIREMENTS: readonly OrdinanceRequirement[] = ['police', 'park', 'landfill', 'gas_plant', 'recycling_center'];

/** The numbers of one ordinance (`BALANCE.ordinances`). */
export interface OrdinanceNumbers {
  readonly enact: number;
  readonly repeal: number;
  readonly constant: number;
  readonly rate: number;
  readonly base: OrdinanceBase;
  readonly income: number;
  readonly effects: Readonly<Partial<Record<OrdinanceEffect, number>>>;
  /** Monthly multipliers of the demand of developer types (P5-04, AP-09): above 1 only while the demand is positive. */
  readonly demand?: Readonly<Partial<Record<DeveloperType, number>>>;
  readonly requires: readonly OrdinanceRequirement[];
}

const NUMBERS: Readonly<Record<OrdinanceId, OrdinanceNumbers>> = BALANCE.ordinances;

export function ordinanceNumbers(id: OrdinanceId): OrdinanceNumbers {
  return NUMBERS[id];
}

export function isEnacted(state: GameState, id: OrdinanceId): boolean {
  return state.economy.ordinances.includes(id);
}

/** `ordinances` with `id` added in `ORDINANCE_IDS` order (sorted, each once: the saved form). */
export function withOrdinance(ordinances: readonly OrdinanceId[], id: OrdinanceId): OrdinanceId[] {
  return ORDINANCE_IDS.filter((o) => o === id || ordinances.includes(o));
}

/** `ordinances` without `id`. */
export function withoutOrdinance(ordinances: readonly OrdinanceId[], id: OrdinanceId): OrdinanceId[] {
  return ordinances.filter((o) => o !== id);
}

// ---------------------------------------------------------------- availability

/** The city's first month (month index 0): no ordinance can be enacted yet (BALANCE §7 E). */
export function isFirstMonth(state: GameState): boolean {
  return monthIndexOf(state.tick) === 0;
}

function finished(b: Building): boolean {
  return b.state !== 'construction';
}

/** Whether the city has `requirement` now: a finished building of it, or for a landfill any landfill tile. */
export function hasRequirement(state: GameState, requirement: OrdinanceRequirement): boolean {
  if (requirement === 'landfill') {
    const { zone } = state.world;
    for (let i = 0; i < zone.length; i++) if (zone[i] === ZoneType.Landfill) return true;
    return false;
  }
  for (const b of state.buildings) {
    if (!finished(b)) continue;
    const spec = catalogSpec(b.kind);
    if (!spec) continue;
    if (requirement === 'police' && spec.role === 'police') return true;
    if (requirement === 'park' && spec.role === 'parks') return true;
    if (requirement === b.kind) return true;
  }
  return false;
}

/** The buildings `id` still needs, in its `requires` order (empty: none missing). */
export function missingRequirements(state: GameState, id: OrdinanceId): OrdinanceRequirement[] {
  return NUMBERS[id].requires.filter((r) => !hasRequirement(state, r));
}

/** Why an ordinance cannot be enacted now: already in force, the first month, or buildings it needs. */
export type OrdinanceBlock = 'in_force' | 'first_month' | 'requires';

export interface OrdinanceAvailability {
  /** `enactOrdinance` would pass its own checks (funds aside). */
  available: boolean;
  block: OrdinanceBlock | null;
  /** With `requires`: what is missing. */
  missing: OrdinanceRequirement[];
}

/** Whether `id` may be enacted now and, if not, why (the command and the budget window share it). */
export function ordinanceAvailability(state: GameState, id: OrdinanceId): OrdinanceAvailability {
  if (isEnacted(state, id)) return { available: false, block: 'in_force', missing: [] };
  if (isFirstMonth(state)) return { available: false, block: 'first_month', missing: [] };
  const missing = missingRequirements(state, id);
  if (missing.length > 0) return { available: false, block: 'requires', missing };
  return { available: true, block: null, missing: [] };
}

// ---------------------------------------------------------------- price

/** Residents of the city now: residents of the active R buildings (the population `computeStats` counts). */
export function residentsOf(state: GameState): number {
  let residents = 0;
  for (const b of state.buildings) {
    if (b.kind === 'R' && b.state === 'active') residents += capacityOf(b);
  }
  return residents;
}

function inBaseGroup(base: Exclude<OrdinanceBase, 'residents'>, b: Pick<Building, 'kind'>): boolean {
  const spec = catalogSpec(b.kind);
  if (!spec) return false;
  if (base === 'recycling') return b.kind === 'recycling_center';
  return spec.role === base;
}

/**
 * The base of a monthly rate now, exact: residents, or the month's expense of the group at the funding it
 * has (`buildingUpkeepOf`, unrounded — the § of funding SC4 multiplies).
 */
export function ordinanceBaseOf(state: GameState, base: OrdinanceBase): number {
  if (base === 'residents') return residentsOf(state);
  let spend = 0;
  for (const b of state.buildings) if (inBaseGroup(base, b)) spend += buildingUpkeepOf(state, b);
  return spend;
}

/**
 * Monthly price of `id` with the city as it is now, exact (`constant + rate × base`): it joins the
 * `ordinances` line unrounded, the line is rounded once at the close (P3-D04). The same whether it is in
 * force or not, so the budget window can show it before enacting.
 */
export function exactOrdinanceCost(state: GameState, id: OrdinanceId): number {
  const n = NUMBERS[id];
  return n.constant + (n.rate === 0 ? 0 : n.rate * ordinanceBaseOf(state, n.base));
}

/** `exactOrdinanceCost` in whole dollars: what one ordinance alone costs a month (window, preview). */
export function ordinanceCost(state: GameState, id: OrdinanceId): number {
  return roundMoney(exactOrdinanceCost(state, id));
}

/**
 * Upkeep source of finance.ts: each ordinance in force, at its exact monthly price, on the `ordinances` line.
 * Each base is counted once for all of them (P3-16: a base walks every building) — the same numbers as
 * `exactOrdinanceCost` one by one.
 */
export function ordinanceUpkeep(state: GameState, add: (item: UpkeepItem) => void): void {
  const bases = new Map<OrdinanceBase, number>();
  for (const id of state.economy.ordinances) {
    const n = NUMBERS[id];
    let base = 0;
    if (n.rate !== 0) {
      base = bases.get(n.base) ?? ordinanceBaseOf(state, n.base);
      bases.set(n.base, base);
    }
    add({ line: 'ordinances', amount: n.constant + (n.rate === 0 ? 0 : n.rate * base) });
  }
}

/** What the ordinances in force bring a month (gambling: 100), whole dollars: the `gambling` income line. */
export function ordinanceIncome(state: GameState): number {
  let income = 0;
  for (const id of state.economy.ordinances) income += NUMBERS[id].income;
  return income;
}

/**
 * How the `ordinances` line of the month changes when `id` is enacted (positive) or repealed (negative), in
 * whole dollars: the line is rounded once, so this is the honest change of the bill (`lineUpkeepChange`).
 */
export function ordinanceLineChange(state: GameState, id: OrdinanceId): number {
  let exact = 0;
  for (const o of state.economy.ordinances) exact += exactOrdinanceCost(state, o);
  const own = exactOrdinanceCost(state, id);
  const after = isEnacted(state, id) ? exact - own : exact + own;
  return roundMoney(after) - roundMoney(exact);
}

/** Everything the budget window shows of one ordinance before the player acts on it. */
export interface OrdinancePreview extends OrdinanceAvailability {
  id: OrdinanceId;
  enacted: boolean;
  /** One-off price of enacting it (when not in force) and of repealing it. */
  enactCost: number;
  repealCost: number;
  /** Its monthly price now, whole dollars, and how the month's `ordinances` line changes if enacted or repealed. */
  monthlyCost: number;
  lineChange: number;
  /** Income it brings a month (gambling). */
  income: number;
}

export function ordinancePreview(state: GameState, id: OrdinanceId): OrdinancePreview {
  const n = NUMBERS[id];
  return {
    id,
    enacted: isEnacted(state, id),
    ...ordinanceAvailability(state, id),
    enactCost: n.enact,
    repealCost: n.repeal,
    monthlyCost: ordinanceCost(state, id),
    lineChange: ordinanceLineChange(state, id),
    income: n.income,
  };
}

// ---------------------------------------------------------------- effects

/**
 * The factor of `effect` from the ordinances in force: the product of their multipliers, 1 without any
 * (GAME_DESIGN §6: multipliers of one effect multiply). Crime with neighborhood watch, curfew and youth
 * sports is 0.95³; with gambling too, × 1.20. The product runs in `ORDINANCE_IDS` order, so it is the same number
 * on every engine.
 */
export function ordinanceFactor(state: GameState, effect: OrdinanceEffect): number {
  let factor = 1;
  for (const id of state.economy.ordinances) factor *= NUMBERS[id].effects[effect] ?? 1;
  return factor;
}

/** The demand ordinances of one developer type: what holds it back (≤ 1) and what lifts it while positive (≥ 1). */
export interface DemandOrdinanceFactors {
  /** Product of the multipliers below 1 (Clean Air, the conservations, Paper Reduction): 1 without any. */
  down: number;
  /** Product of the multipliers above 1 (Tourism Promotion on shops): they act only on positive demand (X11). */
  up: number;
}

/**
 * The demand multipliers of the ordinances in force on developer type `t` (GAME_DESIGN proto-5 §5, P5-04): the files'
 * monthly values by type (AP-09, X11) — Clean Air ID; Water Conservation IA, ID, IM, IHT; Power Conservation ID, IM,
 * IHT; Paper Reduction Co§§, Co§§§; Tourism Promotion Cs§, Cs§§, Cs§§§ (up). In `ORDINANCE_IDS` order.
 */
export function ordinanceDemandFactors(state: GameState, t: DeveloperType): DemandOrdinanceFactors {
  let down = 1;
  let up = 1;
  for (const id of state.economy.ordinances) {
    const f = NUMBERS[id].demand?.[t];
    if (f === undefined) continue;
    if (f < 1) down *= f;
    else up *= f;
  }
  return { down, up };
}
