// Social indicators (GAME_DESIGN proto-2 §3.3, P2-04): education and health of R buildings — saved
// whole points that move a little each month — and crime and fire risk of R/C/I — derived 0..100
// values recomputed from the police and fire fields, unemployment, flammability and street waste. Pure
// formulas plus the monthly steps: education right after the services are allocated (`servicesSystem`,
// ARCHITECTURE §4 step 3), health after the waste of the month (`socialSystem`, step 5, P2-06). Their
// effect on desirability is social-field.ts. Nothing here touches the RNG.
//
// Fire risk (proto-3 P3-06, GAME_DESIGN proto-3 §11): the building's flammability as a percentage of 255
// (street backlog included, fires.ts) times the share of fires the fire strength on its footprint would
// not put out (`fireRiskOf`).
//
// Crime (proto-3 P3-05, GAME_DESIGN proto-3 §10; AP-05, AP-06): homes breed it — a home's index is its
// criminality (the SC4 middle-class curve of its education) plus up to +10 points of unemployment, times the
// ordinances, on the scale `crime.fullScale` % = 100; shops and factories breed none and carry the mean of
// the homes within `crime.district` tiles. The police field on a building's footprint then prevents up to
// half of it (`suppression`). `cityCrime` computes the whole city in one pass; the inspector, the maps, the
// city summary, desirability and the placement preview all read it.
//
// Effect coverage (P2-D19) of the allocated services (schools, health): served / demand for a building
// with demand of the service, 1 for a building without demand that a working facility reaches, 0 otherwise.
// The targets at coverage 0 and 1 are AP-15 (`places.target`, P3-07); the health ordinances multiply the
// health target before pollution and street waste take their share.
//
// Carrying indicators over (records keep whole points; P2-06 calls these in growth):
// - an upgrade (more residents on the same record): newcomers arrive neutral — `grownIndicators`;
//   a downgrade or decay keeps the values of those who stay;
// - a rebuild on a larger lot (P5-02): the new record takes the residents-weighted mean of its parts — `mergedIndicators`;
// - abandonment: the record keeps its values but houses nobody and is never updated;
// - demolition or clearing: the values go with the record; a new building starts neutral.

import { BALANCE } from '../config/balance.ts';
import type { GameState } from '../state.ts';
import { isZoneKey } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { summedArea, areaSum } from '../world/summed-area.ts';
import { coverageField, footprintStrength, type CoverageField } from './coverage-field.ts';
import { capacityOf } from './economy.ts';
import { fireHazard, fireRiskOf, flammabilityOf, type FireHazard } from './fires.ts';
import { ordinanceFactor } from './ordinances.ts';
import { coverageMap } from './service-allocation.ts';
import { allocateServices, type CityServices } from './services.ts';
import type { SimSystem } from './tick.ts';
import { streetWastePressure } from './waste-effects.ts';
import { waterHealthTerm, waterPollutionField } from './water-pollution.ts';

const S = BALANCE.social;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Whole points 0..`social.max`. */
function points(value: number): number {
  return clamp(Math.round(value), 0, S.max);
}

/** Rounds half away from zero, so a fall and a rise of the same size take the same steps. */
function roundHalfAway(value: number): number {
  return Math.sign(value) * Math.round(Math.abs(value));
}

const TARGET = BALANCE.places.target;

/**
 * The education an R building tends to with education coverage `coverage` (0..1): from
 * `places.target.education.unserved` without a school to `served` at full coverage (AP-15), whole points.
 */
export function educationTarget(coverage: number): number {
  const { unserved, served } = TARGET.education;
  return points(unserved + (served - unserved) * clamp(coverage, 0, 1));
}

/**
 * The health an R building tends to (GAME_DESIGN proto-3 §12, AP-15): from `places.target.health.unserved`
 * to `served` by health coverage, times the health ordinances (`ordinance`: `ordinanceFactor(state,
 * 'healthTarget')`, ×1.10 each), plus `air.healthPer` (≤ 0) per point of the pollution layer on its tile (SC4
 * scale, P3-08, AP-12), plus `extra` (≤ 0: street waste, P2-05/P2-06), plus `waterPollution.healthPer` (−0.1) per
 * unit of the positive water pollution on its tile (`water`, P4-04, AP-32); never below `social.target.health.min`,
 * whole points.
 */
export function healthTarget(coverage: number, pollution: number, extra = 0, ordinance = 1, water = 0): number {
  const { unserved, served } = TARGET.health;
  const { min } = S.target.health;
  const value =
    (unserved + (served - unserved) * clamp(coverage, 0, 1)) * ordinance + BALANCE.air.healthPer * pollution + extra + waterHealthTerm(water);
  return points(Math.max(min, value));
}

/**
 * One month of an indicator (GAME_DESIGN §3.3, P2-D13): `value += round((target − value) · rate)`,
 * at least 1 towards the target while they differ, never past it; whole points 0..`social.max`.
 */
export function stepIndicator(value: number, target: number, rate: number): number {
  const gap = target - value;
  if (gap === 0) return points(value);
  const step = roundHalfAway(gap * rate);
  const move = step === 0 ? Math.sign(gap) : Math.abs(step) > Math.abs(gap) ? gap : step;
  return points(value + move);
}

const C = BALANCE.crime;

/**
 * Criminality of a home, percent of its residents (AP-06): the SC4 middle-class curve over our education
 * 0–100 (≈ EQ 0–200), linear between the points of `crime.criminality` — 15 % at 0, 11 % at 50, 0 at 100.
 */
export function criminality(education: number): number {
  const { education: xs, percent: ys } = C.criminality;
  const e = clamp(education, xs[0]!, xs[xs.length - 1]!);
  let k = 1;
  while (k < xs.length - 1 && xs[k]! < e) k++;
  const x0 = xs[k - 1]!;
  const x1 = xs[k]!;
  return ys[k - 1]! + ((ys[k]! - ys[k - 1]!) * (e - x0)) / (x1 - x0);
}

/** Percentage points unemployment adds to criminality (AP-06): up to `points` (+10), reached at a jobless share of `full`. */
export function unemploymentCrime(unemployment: number): number {
  return C.unemployment.points * clamp(unemployment / C.unemployment.full, 0, 1);
}

/**
 * Crime a home breeds before the police, on the index scale (100 = `fullScale` % criminality), unrounded
 * and not capped: its criminality plus the unemployment points, times the ordinances' factor (`ordinance`:
 * `ordinanceFactor(state, 'crime')`).
 */
export function homeCrime(education: number, unemployment: number, ordinance = 1): number {
  return ((criminality(education) + unemploymentCrime(unemployment)) * ordinance * 100) / C.fullScale;
}

/**
 * Share of crime police strength `strength` prevents (AP-05): `max · min(1, strength / full)` — linear up
 * to strength `full` (100), never above `max` (50 %, BALANCE §18 P); 0 without police.
 */
export function suppression(strength: number): number {
  if (!(strength > 0)) return 0;
  return C.suppression.max * Math.min(1, strength / C.suppression.full);
}

/** Crime index after the police: `raw · (1 − suppression(strength))`, whole points 0..100. */
export function suppressedCrime(raw: number, strength: number): number {
  return points(raw * (1 - suppression(strength)));
}

/** Crime of the city's active R/C/I and where it comes from (one moment, `cityCrime`). */
export interface CityCrime {
  /** Crime 0..100 of every active R/C/I by id (whole points, after the police). */
  byId: Map<number, number>;
  /** Before the police (unrounded, uncapped): a home's own, a shop's or factory's district mean, by id. */
  raw: Map<number, number>;
  /** The police strength on each footprint (the mean of its tiles), by id. */
  strength: Map<number, number>;
  /** `ordinanceFactor(state, 'crime')` it used. */
  ordinance: number;
}

/**
 * Crime of every active R/C/I building now (GAME_DESIGN proto-3 §10, AP-05, AP-06): a home's `homeCrime`
 * from its education, the city's unemployment and the ordinances; a shop's or factory's — the mean of the
 * homes' (before the police) within `crime.district` tiles of its footprint, weighted by residents, 0
 * without homes there; each then × (1 − `suppression`) of the police strength on its own footprint.
 * `field`: the police field to read (the moment's by default; a preview passes one with a new station).
 * `details: false` leaves `raw` and `strength` empty — the desirability recompute reads `byId` only (P3-16: two maps
 * fewer to fill every month close).
 */
export function cityCrime(state: GameState, field: CoverageField = coverageField(state, 'police'), details = true): CityCrime {
  const ordinance = ordinanceFactor(state, 'crime');
  const { unemployment } = state.stats;
  const { width, height } = state.world;
  const out: CityCrime = { byId: new Map(), raw: new Map(), strength: new Map(), ordinance };
  // Homes first: their own crime, and residents and residents × crime stamped on their tiles.
  let weights: Float64Array | null = null;
  let crimes: Float64Array | null = null;
  const workplaces: Building[] = [];
  for (const b of state.buildings) {
    if (b.state !== 'active' || !isZoneKey(b.kind)) continue;
    if (b.kind !== 'R') {
      workplaces.push(b);
      continue;
    }
    const raw = homeCrime(b.education, unemployment, ordinance);
    const s = footprintStrength(field, b);
    if (details) {
      out.raw.set(b.id, raw);
      out.strength.set(b.id, s);
    }
    out.byId.set(b.id, suppressedCrime(raw, s));
    const perTile = capacityOf(b) / (b.w * b.h);
    weights ??= new Float64Array(width * height);
    crimes ??= new Float64Array(width * height);
    for (let y = b.y; y < b.y + b.h; y++) {
      for (let x = b.x; x < b.x + b.w; x++) {
        weights[y * width + x]! += perTile;
        crimes[y * width + x]! += perTile * raw;
      }
    }
  }
  const residents = weights ? summedArea(width, height, weights) : null;
  const bred = crimes ? summedArea(width, height, crimes) : null;
  const r = C.district;
  for (const b of workplaces) {
    let raw = 0;
    if (residents && bred) {
      const x0 = b.x - r;
      const y0 = b.y - r;
      const x1 = b.x + b.w - 1 + r;
      const y1 = b.y + b.h - 1 + r;
      const n = areaSum(residents, x0, y0, x1, y1);
      if (n > 1e-9) raw = areaSum(bred, x0, y0, x1, y1) / n;
    }
    const s = footprintStrength(field, b);
    if (details) {
      out.raw.set(b.id, raw);
      out.strength.set(b.id, s);
    }
    out.byId.set(b.id, suppressedCrime(raw, s));
  }
  return out;
}

/** Crime and fire risk of one active R/C/I building. */
export interface BuildingRisk {
  id: number;
  crime: number;
  fireRisk: number;
}

/** What `cityRisks` may reuse from its caller: crime, the fire field, the fire hazard. */
export interface RiskInputs {
  /** With the street backlog's share of flammability (the default: maps, inspector); desirability leaves it out. */
  waste?: boolean;
  crime?: CityCrime;
  fire?: CoverageField;
  hazard?: FireHazard;
}

/**
 * Crime and fire risk of every active R/C/I building, in id order, from the police field (`cityCrime`, or
 * `crime` when the caller has it), the fire field and flammability (fires.ts) and the last stats. Derived
 * (P2-D14). With `waste` (the default: maps, inspector) the street backlog of the building adds to its
 * flammability (`streetWastePressure`); desirability reads the risks without it, because street waste
 * already has its own term there (P2-D21).
 */
export function cityRisks(state: GameState, options: RiskInputs = {}): BuildingRisk[] {
  const withWaste = options.waste ?? true;
  const crime = (options.crime ?? cityCrime(state)).byId;
  const field = options.fire ?? coverageField(state, 'fire');
  const hazard = withWaste ? (options.hazard ?? fireHazard(state)) : null;
  const out: BuildingRisk[] = [];
  for (const b of state.buildings) {
    if (b.state !== 'active' || !isZoneKey(b.kind)) continue;
    const f = hazard ? (hazard.flammability.get(b.id) ?? 0) : flammabilityOf(state, b, { waste: false });
    out.push({ id: b.id, crime: crime.get(b.id) ?? 0, fireRisk: fireRiskOf(f, footprintStrength(field, b)) });
  }
  return out;
}

/** Whether a record's education and health move: active R (they mean nothing anywhere else). */
function hasIndicators(b: Building): boolean {
  return b.state === 'active' && b.kind === 'R';
}

/** One monthly step of education of every active R building towards its target. */
export function updateEducation(state: GameState, services: CityServices): void {
  const coverage = coverageMap(services.education);
  for (const b of state.buildings) {
    if (!hasIndicators(b)) continue;
    b.education = stepIndicator(b.education, educationTarget(coverage.get(b.id) ?? 0), S.rate.education);
  }
}

/** Health penalty (≤ 0) of a building's street backlog (GAME_DESIGN §5.1). */
export function wasteHealthExtra(b: Building): number {
  return streetWastePressure(b.waste).health;
}

/**
 * One monthly step of health of every active R building towards its target: health coverage, the health
 * ordinances in force (`ordinanceFactor(state, 'healthTarget')`), the air and water pollution of its anchor tile and
 * `extra(b)` (≤ 0) — by default the penalty of its street backlog.
 */
export function updateHealth(state: GameState, services: CityServices, extra: (b: Building) => number = wasteHealthExtra): void {
  const coverage = coverageMap(services.health);
  const ordinance = ordinanceFactor(state, 'healthTarget');
  const { world } = state;
  const water = waterPollutionField(state);
  for (const b of state.buildings) {
    if (!hasIndicators(b)) continue;
    const anchor = b.y * world.width + b.x;
    const pollution = world.pollution[anchor] ?? 0;
    b.health = stepIndicator(b.health, healthTarget(coverage.get(b.id) ?? 0, pollution, extra(b), ordinance, water[anchor] ?? 0), S.rate.health);
  }
}

/**
 * Services and indicators of one month in one call (tests and tools): allocate the services, one
 * step of education and one of health. The game splits it around the waste step (`servicesSystem`,
 * `socialSystem`), so health sees the backlog after this month's collection.
 */
export function socialMonthly(state: GameState): CityServices {
  const services = allocateServices(state);
  updateEducation(state, services);
  updateHealth(state, services);
  return services;
}

/**
 * Step 3 of the month close (ARCHITECTURE §4): allocate the services after the utilities and move
 * education. The allocation is kept for the rest of the close (health, risks, fires, desirability).
 */
export const servicesSystem: SimSystem = {
  name: 'services',
  monthly: (state, _ctx, month) => {
    const services = allocateServices(state);
    if (month) month.services = services;
    updateEducation(state, services);
  },
};

/** Step 5: health towards its target with this month's street waste (fires of step 6 read fires.ts). */
export const socialSystem: SimSystem = {
  name: 'social',
  monthly: (state, _ctx, month) => {
    updateHealth(state, month?.services ?? allocateServices(state));
  },
};

/** Education and health of a record. */
export type Indicators = Pick<Building, 'education' | 'health'>;

/**
 * Indicators of a building whose residents go from `from` to `to` (an upgrade, GAME_DESIGN §3.3): the
 * newcomers arrive with the neutral values, so the record moves towards neutral by their share. Fewer
 * residents (decay) or the same number keep the values. Whole points.
 */
export function grownIndicators(current: Indicators, from: number, to: number): Indicators {
  if (to <= from || to <= 0) return { education: current.education, health: current.health };
  const { neutral } = S;
  const mix = (value: number, start: number): number => points((value * from + start * (to - from)) / to);
  return { education: mix(current.education, neutral.education), health: mix(current.health, neutral.health) };
}

/**
 * Indicators of a building that replaces `parts` (a rebuild on a larger lot, P5-02): the mean of the parts weighted by their
 * residents; neutral when they house nobody. Whole points; nothing is created from nothing.
 */
export function mergedIndicators(
  parts: readonly (Pick<Building, 'kind' | 'stage' | 'w' | 'h' | 'education' | 'health'> & Partial<Pick<Building, 'state' | 'developer'>>)[],
): Indicators {
  let weight = 0;
  let education = 0;
  let health = 0;
  for (const p of parts) {
    // An abandoned house (absorbed by a rebuild) houses nobody: it weighs nothing.
    const w = p.kind === 'R' && (p.state ?? 'active') !== 'abandoned' ? capacityOf(p) : 0;
    weight += w;
    education += p.education * w;
    health += p.health * w;
  }
  if (weight === 0) return { education: S.neutral.education, health: S.neutral.health };
  return { education: points(education / weight), health: points(health / weight) };
}
