// Social indicators (GAME_DESIGN proto-2 §3.3, P2-04): education and health of R buildings — saved
// whole points that move a little each month — and crime and fire risk of R/C/I — derived 0..100
// values recomputed from coverage, unemployment and street waste. Pure formulas plus the monthly
// steps: education right after the services are allocated (`servicesSystem`, ARCHITECTURE §4 step 3),
// health and the risks after the waste of the month (`socialSystem`, step 5, P2-06). Their effect on
// desirability is social-field.ts. Nothing here touches the RNG.
//
// Effect coverage (P2-D19): served / demand for a building with demand of the service, 1 for a building
// without demand that a working facility reaches (C/I for police), 0 otherwise.
//
// Carrying indicators over (records keep whole points; P2-06 calls these in growth):
// - an upgrade (more residents on the same record): newcomers arrive neutral — `grownIndicators`;
//   a downgrade or decay keeps the values of those who stay;
// - a 2×2 merge: the new record takes the residents-weighted mean of its parts — `mergedIndicators`;
// - abandonment: the record keeps its values but houses nobody and is never updated;
// - demolition or clearing: the values go with the record; a new building starts neutral.

import { BALANCE } from '../config/balance.ts';
import type { GameState } from '../state.ts';
import { isZoneKey, type StageKey, type ZoneKey } from '../types.ts';
import { stageKeyOf, type Building } from '../world/buildings.ts';
import { capacityOf } from './economy.ts';
import { coverageMap } from './service-allocation.ts';
import { allocateServices, type CityServices } from './services.ts';
import type { SimSystem } from './tick.ts';
import { streetWastePressure } from './waste-effects.ts';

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

/**
 * The education an R building tends to with education coverage `coverage` (0..1): from
 * `target.education.unserved` without a school to `served` at full coverage, whole points.
 */
export function educationTarget(coverage: number): number {
  const { unserved, served } = S.target.education;
  return points(unserved + (served - unserved) * clamp(coverage, 0, 1));
}

/**
 * The health an R building tends to: from `unserved` to `served` by health coverage, minus
 * `pollutionPer` per point of pollution on its tile, plus `extra` (≤ 0: street waste, P2-05/P2-06);
 * never below `target.health.min`, whole points.
 */
export function healthTarget(coverage: number, pollution: number, extra = 0): number {
  const { unserved, served, pollutionPer, min } = S.target.health;
  const value = unserved + (served - unserved) * clamp(coverage, 0, 1) + pollutionPer * pollution + extra;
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

/**
 * Crime of an active R/C/I building, 0..100 whole points: the zone's base plus `unemploymentPer` per
 * percent of city unemployment (`stats.unemployment`, 0..1) plus `extra`, of which full police coverage
 * removes `policeReduction`. Bounded and linear: no runaway feedback.
 */
export function crimeOf(zone: ZoneKey, policeCoverage: number, unemployment: number, extra = 0): number {
  const { base, unemploymentPer, policeReduction } = S.crime;
  const raw = base[zone] + unemploymentPer * clamp(unemployment, 0, 1) * 100 + extra;
  return points(raw * (1 - policeReduction * clamp(policeCoverage, 0, 1)));
}

/**
 * Fire risk of an active R/C/I building, 0..100 whole points: the zone's base plus its stage's extra
 * plus `extra` (street waste, P2-05/P2-06), of which full fire coverage removes `fireReduction`.
 */
export function fireRiskOf(zone: ZoneKey, stage: StageKey, fireCoverage: number, extra = 0): number {
  const { base, stageExtra, fireReduction } = S.fireRisk;
  const raw = base[zone] + stageExtra[stage] + extra;
  return points(raw * (1 - fireReduction * clamp(fireCoverage, 0, 1)));
}

/** Effect coverage of the four services by building id (missing: 0). */
export interface CoverageMaps {
  police: ReadonlyMap<number, number>;
  fire: ReadonlyMap<number, number>;
  education: ReadonlyMap<number, number>;
  health: ReadonlyMap<number, number>;
}

export function coverageMaps(services: CityServices): CoverageMaps {
  return {
    police: coverageMap(services.police),
    fire: coverageMap(services.fire),
    education: coverageMap(services.education),
    health: coverageMap(services.health),
  };
}

/** Crime and fire risk of one active R/C/I building. */
export interface BuildingRisk {
  id: number;
  crime: number;
  fireRisk: number;
}

/**
 * Crime and fire risk of every active R/C/I building, in id order, from the given allocations and the
 * last stats. Derived (P2-D14). With `waste` (the default: maps, inspector, local fires) the street
 * backlog of the building adds its fire risk (`streetWastePressure`); desirability reads the risks
 * without it, because street waste already has its own term there (P2-D21).
 */
export function cityRisks(state: GameState, services: CityServices, options: { waste?: boolean } = {}): BuildingRisk[] {
  const withWaste = options.waste ?? true;
  const police = coverageMap(services.police);
  const fire = coverageMap(services.fire);
  const { unemployment } = state.stats;
  const out: BuildingRisk[] = [];
  for (const b of state.buildings) {
    if (b.state !== 'active' || !isZoneKey(b.kind)) continue;
    const extra = withWaste ? streetWastePressure(b.waste).fireRisk : 0;
    out.push({
      id: b.id,
      crime: crimeOf(b.kind, police.get(b.id) ?? 0, unemployment),
      fireRisk: fireRiskOf(b.kind, stageKeyOf(b), fire.get(b.id) ?? 0, extra),
    });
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
 * One monthly step of health of every active R building towards its target: health coverage, the
 * pollution of its anchor tile and `extra(b)` (≤ 0) — by default the penalty of its street backlog.
 */
export function updateHealth(state: GameState, services: CityServices, extra: (b: Building) => number = wasteHealthExtra): void {
  const coverage = coverageMap(services.health);
  const { world } = state;
  for (const b of state.buildings) {
    if (!hasIndicators(b)) continue;
    const pollution = world.pollution[b.y * world.width + b.x] ?? 0;
    b.health = stepIndicator(b.health, healthTarget(coverage.get(b.id) ?? 0, pollution, extra(b)), S.rate.health);
  }
}

/**
 * Services and indicators of one month in one call (tests and tools): allocate the four services, one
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

/**
 * Step 5: health towards its target with this month's street waste, then crime and fire risk of every
 * active R/C/I for the local fire of step 6.
 */
export const socialSystem: SimSystem = {
  name: 'social',
  monthly: (state, _ctx, month) => {
    const services = month?.services ?? allocateServices(state);
    updateHealth(state, services);
    if (month) month.risks = cityRisks(state, services);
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
 * Indicators of a 2×2 that replaces `parts` (a merge): the mean of the parts weighted by their
 * residents; neutral when they house nobody. Whole points; nothing is created from nothing.
 */
export function mergedIndicators(parts: readonly Pick<Building, 'kind' | 'level' | 'w' | 'h' | 'education' | 'health'>[]): Indicators {
  let weight = 0;
  let education = 0;
  let health = 0;
  for (const p of parts) {
    const w = p.kind === 'R' ? capacityOf('R', stageKeyOf(p)) : 0;
    weight += w;
    education += p.education * w;
    health += p.health * w;
  }
  if (weight === 0) return { education: S.neutral.education, health: S.neutral.health };
  return { education: points(education / weight), health: points(health / weight) };
}
