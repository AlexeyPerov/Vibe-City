// Strikes (GAME_DESIGN proto-3 §3, P3-02, ARCHITECTURE §5 step 3): police and fire strike when their
// buildings are funded below 100 %, schools and health when they are overcrowded (the places grade of the
// department below 5 of 5: `allocationGrade`, service-allocation.ts, P3-07). A striking department works
// at 20 % (`strikeFactor`, funding.ts) for up to 18 months; the strike ends sooner once the mean funding of
// its buildings is back to 90 % (schools and health: the grade to 4 of 5), or when the department has no
// finished building left. Numbers: `BALANCE.strikes` (AP-04).
//
// Decided once a month, at the close, after the services are allocated (`strikesSystem`): the close of
// month M reads M's funding and load and the strike acts from the next allocation on (the UI at once, the
// close of M + 1) — "by the state of the last month" of ARCHITECTURE §5. The chance is drawn from the
// city's strike stream: a generator derived from the seed, the month and the service
// (`strikeDraw`), never from the simulation RNG and with nothing to save — the same city and commands
// strike the same way, and a save/load in between changes nothing.
//
// Proto-4 (P4-05, DECISIONS P4-D02 answer 4а, AP-36): the utility departments power, water and waste strike too, over
// the department's level (the Budget slider — not one plant's own funding): chance `utilityStrikes.chance ·
// shortfall^power`, 12 closes, over at 90 %; their buildings work at 20 % (`strikeFactor`, X15).

import { BALANCE } from '../config/balance.ts';
import { catalogSpec } from '../config/civic.ts';
import type { ServiceAllocation } from '../contracts.ts';
import { hash32, nextFloat, seedRng } from '../rng.ts';
import type { GameState } from '../state.ts';
import { isServiceKind, SERVICE_KINDS, STRIKE_DEPARTMENTS, type ServiceKind, type StrikeDepartment } from '../types.ts';
import { monthIndexOf } from './clock.ts';
import { meanFunding } from './funding.ts';
import { allocationGrade, GRADE_MAX } from './service-allocation.ts';
import { allocateService } from './services.ts';
import type { SimSystem } from './tick.ts';

export { GRADE_MAX, placesGrade, type PlacesLoad } from './service-allocation.ts';

const S = BALANCE.strikes;
const U = BALANCE.utilityStrikes;

/** Salt of the strike stream: "strk". */
export const STRIKE_SALT = 0x7374726b;

/** Services that strike over funding (police, fire) or over the places grade (schools, health). */
export type FundingStrikeService = Extract<ServiceKind, 'police' | 'fire'>;
export type PlacesStrikeService = Extract<ServiceKind, 'education' | 'health'>;

export function strikesOverPlaces(service: StrikeDepartment): service is PlacesStrikeService {
  return service === 'education' || service === 'health';
}

/**
 * Chance a month that a department not on strike starts one (AP-04): `chance · shortfall^power`,
 * `shortfall` in 0..1; 0 without a shortfall.
 */
export function strikeChance(shortfall: number): number {
  if (!(shortfall > 0)) return 0;
  return S.chance * Math.min(1, shortfall) ** S.power;
}

/** Shortfall of police or fire: how far the mean funding of their buildings is below 100 %, 0..1. */
export function fundingShortfall(meanFundingPercent: number): number {
  return Math.min(1, Math.max(0, (100 - meanFundingPercent) / 100));
}

/** Shortfall of schools or health: how far the places grade is below 5 of 5, 0..1. */
export function gradeShortfall(grade: number): number {
  return Math.min(1, Math.max(0, (GRADE_MAX - grade) / GRADE_MAX));
}

/**
 * The grade a strike of schools or health reads (P3-07): the department's places grade from the allocation
 * of its service — the given one (the month close's) or a fresh one (`allocationGrade`: places of the working
 * buildings at their funding without the strike over their users, BALANCE §5).
 */
export function placesGradeOf(state: GameState, service: PlacesStrikeService, allocation?: ServiceAllocation): number {
  return allocationGrade(allocation ?? allocateService(state, service)).grade;
}

/**
 * The strike draw of `service` at the close of month `monthIndex` in a city of `seed`: a float in [0, 1)
 * from a generator of its own (`STRIKE_SALT`), the same whatever else the city drew.
 */
export function strikeDraw(seed: number, monthIndex: number, service: StrikeDepartment): number {
  // The services keep their proto-3 indices (they come first in `STRIKE_DEPARTMENTS`).
  return nextFloat(seedRng(hash32(seed, STRIKE_SALT, monthIndex, STRIKE_DEPARTMENTS.indexOf(service))));
}

/** Why a strike ended: the condition recovered, the term ran out, or no finished building is left. */
export type StrikeEndReason = 'recovered' | 'expired' | 'no_buildings';

export type StrikeChange =
  | { service: StrikeDepartment; change: 'started'; untilTick: number }
  | { service: StrikeDepartment; change: 'ended'; reason: StrikeEndReason };

/** What a strike decision reads for one service. */
export interface StrikeInput {
  /**
   * Mean funding of the department's finished buildings (a utility department: its level, P4-05); `null` without a
   * finished building (no strike then).
   */
  funding: number | null;
  /** Schools and health: the places grade 0..5; ignored for police and fire. */
  grade: number;
}

/** Whether a strike of `service` with `input` may end now (before its term). */
export function strikeRecovered(service: StrikeDepartment, input: StrikeInput): boolean {
  if (strikesOverPlaces(service)) return input.grade >= S.endGrade;
  return input.funding !== null && input.funding >= (isServiceKind(service) ? S.endFunding : U.endFunding);
}

/** Monthly chance that a utility department not on strike starts one (AP-36): `chance · shortfall^power`. */
export function utilityStrikeChance(shortfall: number): number {
  if (!(shortfall > 0)) return 0;
  return U.chance * Math.min(1, shortfall) ** U.power;
}

/** Monthly chance of a new strike of `service` with `input`. */
export function strikeChanceOf(service: StrikeDepartment, input: StrikeInput): number {
  if (input.funding === null) return 0;
  if (!isServiceKind(service)) return utilityStrikeChance(fundingShortfall(input.funding));
  return strikeChance(strikesOverPlaces(service) ? gradeShortfall(input.grade) : fundingShortfall(input.funding));
}

/** How many month closes a strike of `service` lasts at most: 18 for a service (AP-04), 12 for a utility (BALANCE §5 P). */
export function strikeMonths(service: StrikeDepartment): number {
  return isServiceKind(service) ? S.months : U.months;
}

/**
 * The strike decision of the month close that ends on `state.tick` (the last day of a month), service by
 * service: a strike ends when nothing finished is left, when its term is reached (`untilTick` ≤ the first
 * day of the next month) or when it recovered; otherwise a department with a shortfall draws its chance
 * and a strike starts for `strikes.months` months. A strike that ends this close does not restart in it.
 * Writes `economy.strikes`; returns the changes in service order.
 */
export function updateStrikes(state: GameState, inputs: Readonly<Record<StrikeDepartment, StrikeInput>>): StrikeChange[] {
  const changes: StrikeChange[] = [];
  const nextTick = state.tick + 1;
  const month = monthIndexOf(state.tick);
  const { strikes } = state.economy;
  for (const service of STRIKE_DEPARTMENTS) {
    const input = inputs[service];
    const strike = strikes[service];
    if (strike) {
      const reason: StrikeEndReason | null =
        input.funding === null ? 'no_buildings' : nextTick >= strike.untilTick ? 'expired' : strikeRecovered(service, input) ? 'recovered' : null;
      if (reason) {
        strikes[service] = null;
        changes.push({ service, change: 'ended', reason });
      }
      continue;
    }
    const chance = strikeChanceOf(service, input);
    if (chance > 0 && strikeDraw(state.meta.seed, month, service) < chance) {
      const untilTick = nextTick + strikeMonths(service) * BALANCE.time.daysPerMonth;
      strikes[service] = { untilTick };
      changes.push({ service, change: 'started', untilTick });
    }
  }
  return changes;
}

/**
 * The inputs of the strike decision now: mean funding of each department's finished buildings, and the
 * places grade of schools and health from `allocations` (the month close's) or fresh ones.
 */
export function strikeInputs(state: GameState, allocations?: Partial<Record<ServiceKind, ServiceAllocation>> | null): Record<StrikeDepartment, StrikeInput> {
  const out = {} as Record<StrikeDepartment, StrikeInput>;
  for (const service of SERVICE_KINDS) {
    const funding = meanFunding(state, service, true);
    const grade = strikesOverPlaces(service) && funding !== null ? placesGradeOf(state, service, allocations?.[service]) : GRADE_MAX;
    out[service] = { funding, grade };
  }
  // Utility departments (P4-05): the department's level, while it has a finished building.
  for (const department of ['power', 'water', 'waste'] as const) {
    const finished = state.buildings.some((b) => b.state === 'active' && catalogSpec(b.kind)?.department === department);
    out[department] = { funding: finished ? state.economy.funding[department] : null, grade: GRADE_MAX };
  }
  return out;
}

/**
 * Step 3b of the month close: after the services are allocated, strikes start and end (`updateStrikes`)
 * and each change is reported (`strikeStarted`, `strikeEnded`) and kept for the notifications of step 9
 * (`MonthClose.strikes`, P3-11).
 */
export const strikesSystem: SimSystem = {
  name: 'strikes',
  monthly: (state, ctx, month) => {
    const changes = updateStrikes(state, strikeInputs(state, month?.services));
    if (month) month.strikes = changes;
    for (const c of changes) {
      ctx.events.push(
        c.change === 'started'
          ? { kind: 'strikeStarted', service: c.service, untilTick: c.untilTick }
          : { kind: 'strikeEnded', service: c.service, reason: c.reason },
      );
    }
  },
};
