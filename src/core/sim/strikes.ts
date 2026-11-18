// Strikes (GAME_DESIGN proto-3 §3, P3-02, ARCHITECTURE §5 step 3): police and fire strike when their
// buildings are funded below 100 %, schools and health when they are overcrowded (the places grade below
// 5 of 5). A striking department works at 20 % (`strikeFactor`, funding.ts) for up to 18 months; the
// strike ends sooner once the mean funding of its buildings is back to 90 % (schools and health: the grade
// to 4 of 5), or when the department has no finished building left. Numbers: `BALANCE.strikes` (AP-04).
//
// Decided once a month, at the close, after the services are allocated (`strikesSystem`): the close of
// month M reads M's funding and load and the strike acts from the next allocation on (the UI at once, the
// close of M + 1) — "by the state of the last month" of ARCHITECTURE §5. The chance is drawn from the
// city's strike stream: a generator derived from the seed, the month and the service
// (`strikeDraw`), never from the simulation RNG and with nothing to save — the same city and commands
// strike the same way, and a save/load in between changes nothing.

import { BALANCE } from '../config/balance.ts';
import { catalogSpec } from '../config/civic.ts';
import type { ServiceAllocation } from '../contracts.ts';
import { hash32, nextFloat, seedRng } from '../rng.ts';
import type { GameState } from '../state.ts';
import { SERVICE_KINDS, type PlaceableKind, type ServiceKind } from '../types.ts';
import { monthIndexOf } from './clock.ts';
import { fundingEffect, meanFunding, wholeUnits } from './funding.ts';
import { allocateService } from './services.ts';
import type { SimSystem } from './tick.ts';

const S = BALANCE.strikes;

/** Salt of the strike stream: "strk". */
export const STRIKE_SALT = 0x7374726b;

/** Services that strike over funding (police, fire) or over the places grade (schools, health). */
export type FundingStrikeService = Extract<ServiceKind, 'police' | 'fire'>;
export type PlacesStrikeService = Extract<ServiceKind, 'education' | 'health'>;

export function strikesOverPlaces(service: ServiceKind): service is PlacesStrikeService {
  return service === 'education' || service === 'health';
}

/** The top of the places grade: places for every user. */
export const GRADE_MAX = 5;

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
 * The places grade, 0..5 (BALANCE §5: "places / users", 5 of 5 when every user has a place): `5 · places /
 * users`, at most 5; 5 without users.
 */
export function placesGrade(places: number, users: number): number {
  return users <= 0 ? GRADE_MAX : GRADE_MAX * Math.min(1, places / users);
}

/** Places a department has and the users that want them. */
export interface PlacesLoad {
  places: number;
  users: number;
}

/**
 * Places and users of schools or health from an allocation — the interim source of the grade until P3-07
 * gives each school and clinic its SC4 grade (DECISIONS P3-D14). Places: the capacity of the working
 * buildings at their funding (`fundingEffect`), without the strike — a strike does not overcrowd its
 * own schools, or no strike could end before its term. Users: the demand of buildings within reach of a
 * working building (coverage gap `none` or `over_capacity`), whoever serves them.
 */
export function placesLoad(state: GameState, allocation: ServiceAllocation): PlacesLoad {
  let places = 0;
  for (const f of allocation.facilities) {
    if (f.status !== 'working') continue;
    const b = state.buildingIndex.get(f.id);
    const spec = b ? catalogSpec(b.kind) : null;
    if (b && spec) places += wholeUnits(spec.capacity, fundingEffect(b.kind as PlaceableKind, b.funding));
  }
  let users = 0;
  for (const c of allocation.consumers) if (c.gap === 'none' || c.gap === 'over_capacity') users += c.demand;
  return { places, users };
}

/**
 * The grade a strike of schools or health reads (the hook of P3-07): `placesGrade` of `placesLoad` of
 * the service's allocation, the given one (the month close's) or a fresh one.
 */
export function placesGradeOf(state: GameState, service: PlacesStrikeService, allocation?: ServiceAllocation): number {
  const { places, users } = placesLoad(state, allocation ?? allocateService(state, service));
  return placesGrade(places, users);
}

/**
 * The strike draw of `service` at the close of month `monthIndex` in a city of `seed`: a float in [0, 1)
 * from a generator of its own (`STRIKE_SALT`), the same whatever else the city drew.
 */
export function strikeDraw(seed: number, monthIndex: number, service: ServiceKind): number {
  return nextFloat(seedRng(hash32(seed, STRIKE_SALT, monthIndex, SERVICE_KINDS.indexOf(service))));
}

/** Why a strike ended: the condition recovered, the term ran out, or no finished building is left. */
export type StrikeEndReason = 'recovered' | 'expired' | 'no_buildings';

export type StrikeChange =
  | { service: ServiceKind; change: 'started'; untilTick: number }
  | { service: ServiceKind; change: 'ended'; reason: StrikeEndReason };

/** What a strike decision reads for one service. */
export interface StrikeInput {
  /** Mean funding of the department's finished buildings; `null` without one (no strike then). */
  funding: number | null;
  /** Schools and health: the places grade 0..5; ignored for police and fire. */
  grade: number;
}

/** Whether a strike of `service` with `input` may end now (before its term). */
export function strikeRecovered(service: ServiceKind, input: StrikeInput): boolean {
  if (strikesOverPlaces(service)) return input.grade >= S.endGrade;
  return input.funding !== null && input.funding >= S.endFunding;
}

/** Monthly chance of a new strike of `service` with `input`. */
export function strikeChanceOf(service: ServiceKind, input: StrikeInput): number {
  if (input.funding === null) return 0;
  return strikeChance(strikesOverPlaces(service) ? gradeShortfall(input.grade) : fundingShortfall(input.funding));
}

/**
 * The strike decision of the month close that ends on `state.tick` (the last day of a month), service by
 * service: a strike ends when nothing finished is left, when its term is reached (`untilTick` ≤ the first
 * day of the next month) or when it recovered; otherwise a department with a shortfall draws its chance
 * and a strike starts for `strikes.months` months. A strike that ends this close does not restart in it.
 * Writes `economy.strikes`; returns the changes in service order.
 */
export function updateStrikes(state: GameState, inputs: Readonly<Record<ServiceKind, StrikeInput>>): StrikeChange[] {
  const changes: StrikeChange[] = [];
  const nextTick = state.tick + 1;
  const month = monthIndexOf(state.tick);
  const { strikes } = state.economy;
  for (const service of SERVICE_KINDS) {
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
      const untilTick = nextTick + S.months * BALANCE.time.daysPerMonth;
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
export function strikeInputs(state: GameState, allocations?: Partial<Record<ServiceKind, ServiceAllocation>> | null): Record<ServiceKind, StrikeInput> {
  const out = {} as Record<ServiceKind, StrikeInput>;
  for (const service of SERVICE_KINDS) {
    const funding = meanFunding(state, service, true);
    const grade = strikesOverPlaces(service) && funding !== null ? placesGradeOf(state, service, allocations?.[service]) : GRADE_MAX;
    out[service] = { funding, grade };
  }
  return out;
}

/**
 * Step 3b of the month close: after the services are allocated, strikes start and end (`updateStrikes`)
 * and each change is reported (`strikeStarted`, `strikeEnded`).
 */
export const strikesSystem: SimSystem = {
  name: 'strikes',
  monthly: (state, ctx, month) => {
    for (const c of updateStrikes(state, strikeInputs(state, month?.services))) {
      ctx.events.push(
        c.change === 'started'
          ? { kind: 'strikeStarted', service: c.service, untilTick: c.untilTick }
          : { kind: 'strikeEnded', service: c.service, reason: c.reason },
      );
    }
  },
};
