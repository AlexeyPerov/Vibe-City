// Local fires (GAME_DESIGN proto-2 §3.4, P2-06): at most one a month, in one active R/C/I building,
// step 6 of the month close (ARCHITECTURE §4). No spreading, no roads or services burn, no trucks.
//
// Every draw comes from the city's own incident stream (`state.incidents.rng`, saved), never from the
// growth RNG, so a fire does not shift the rest of the simulation's random choices. The draws of a month,
// all from that stream:
// 1. whether a fire breaks out: `nextFloat < chance`, chance = min(monthlyCap, chancePerRiskPoint · Σ risk)
//    times the shortage factor of service penalties (`shortageFactor`: 0 up to 1 000 residents, linear to
//    full at 5 000, P2-D56) — fires grow with the city like the cost of a missing service;
// 2. where: a building picked with probability proportional to its fire risk (id order);
// 3. the outcome: `nextFloat < damageChance` damages it, damageChance = base · (1 − coveredReduction · fire coverage).
// Fire coverage lowers both: the risk of a covered building (fewer and rarer fires) and the damage.
// Nothing is drawn while fires are off (`options.localFires`), during the v1 adaptation, below the
// population ramp, or when the city has no active R/C/I with risk: the chance is 0, the stream stays.
//
// A damaged building is abandoned with cause `fire`: it houses and employs nobody, its street backlog
// stays on the ground as a pile on its anchor tile (mass unchanged), and the city clears or rebuilds the
// lot by the ordinary growth rules. The fire comes at the end of the month: the services it got, the
// waste it made and the taxes of the snapshot stand; the stats after the close show the loss.

import { BALANCE } from '../config/balance.ts';
import type { LocalFireReport } from '../contracts.ts';
import { nextFloat } from '../rng.ts';
import type { ApplyContext } from '../rules/registry.ts';
import type { GameState } from '../state.ts';
import { isZoneKey } from '../types.ts';
import { adaptationActive } from './adaptation.ts';
import { burnBuilding } from './growth-actions.ts';
import type { ZoneBuilding } from './growth-rules.ts';
import { coverageMap } from './service-allocation.ts';
import { allocateServices, type CityServices } from './services.ts';
import { cityRisks, type BuildingRisk } from './social.ts';
import { shortageFactor } from './social-field.ts';
import type { SimSystem } from './tick.ts';

const I = BALANCE.incidents;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** Fires may break out this month: the option is on and no v1 adaptation is running. */
export function firesAllowed(state: Pick<GameState, 'options' | 'adaptation' | 'tick'>): boolean {
  return state.options.localFires && !adaptationActive(state);
}

/**
 * City chance of a fire this month: from the sum of fire risk of the active R/C/I, capped, times
 * `factor` 0..1 — the month close passes `shortageFactor` (the population ramp of service penalties).
 */
export function fireChance(totalRisk: number, factor: number): number {
  return Math.min(I.monthlyCap, I.chancePerRiskPoint * Math.max(0, totalRisk)) * clamp01(factor);
}

/** Chance that a fire damages a building with fire coverage `coverage` (0..1). */
export function damageChance(coverage: number): number {
  return I.damage.base * (1 - I.damage.coveredReduction * clamp01(coverage));
}

/**
 * The month's local fire, if any (the draws in the header): applies the outcome, emits `localFire`
 * and returns the report. `risks` are those of `cityRisks` (street waste included), `services` the
 * allocation of this close (fire coverage of the building).
 */
export function localFireMonthly(
  state: GameState,
  ctx: ApplyContext,
  risks: readonly BuildingRisk[],
  services: CityServices,
): LocalFireReport | null {
  if (!firesAllowed(state)) return null;
  let total = 0;
  for (const r of risks) total += r.fireRisk;
  // During the adaptation fires are off (above); after it `shortageFactor` is the population ramp alone.
  const chance = fireChance(total, shortageFactor(state));
  if (chance <= 0) return null;
  const rng = state.incidents.rng;
  if (!(nextFloat(rng) < chance)) return null;

  const target = nextFloat(rng) * total;
  let acc = 0;
  let picked: BuildingRisk | null = null;
  for (const r of risks) {
    if (r.fireRisk <= 0) continue;
    acc += r.fireRisk;
    picked = r;
    if (target < acc) break;
  }
  const b = picked ? state.buildingIndex.get(picked.id) : undefined;
  if (!b || !isZoneKey(b.kind) || b.state !== 'active') throw new Error('localFireMonthly: the risks do not match the buildings');

  const damage = damageChance(coverageMap(services.fire).get(b.id) ?? 0);
  const damaged = nextFloat(rng) < damage;
  if (damaged) burnBuilding(state, ctx, b as ZoneBuilding);
  const fire: LocalFireReport = {
    buildingId: b.id,
    tile: b.y * state.world.width + b.x,
    outcome: damaged ? 'damaged' : 'extinguished',
    chance,
    damageChance: damage,
  };
  ctx.events.push({ kind: 'localFire', fire: { ...fire } });
  return fire;
}

/** Step 6 of the month close: the risks and allocation of steps 3 and 5 (computed here when absent). */
export const incidentsSystem: SimSystem = {
  name: 'incidents',
  monthly: (state, ctx, month) => {
    if (!firesAllowed(state)) return;
    const services = month?.services ?? allocateServices(state);
    const risks = month?.risks ?? cityRisks(state, services);
    const fire = localFireMonthly(state, ctx, risks, services);
    if (month) month.fire = fire;
  },
};
