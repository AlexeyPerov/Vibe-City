// The 16 ordinances in their own systems (GAME_DESIGN proto-3 §6, PLAN K07, P3-11): enacting one moves its own
// quantity the right way — through the function the month close runs for it — and nothing else it should not;
// repealing it brings the quantity back exactly. Then one close with all of them in force against the same city
// without: the steps of the close read them.

import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import type { SimEvent } from '../events.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, stampPlaceable, stampPlant, wire } from '../rules/test-helpers.ts';
import type { GameState } from '../state.ts';
import { ORDINANCE_IDS, type DeveloperType, type OrdinanceId } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { airAt } from './air.ts';
import { explainDemand } from './economy.ts';
import { fireHazard } from './fires.ts';
import { ordinanceAvailability } from './ordinances.ts';
import { allocateServices } from './services.ts';
import { cityCrime, updateHealth } from './social.ts';
import { stepTick } from './tick.ts';
import { zoneTypes } from './taxes.ts';
import { recomputeUtilities } from './utilities.ts';
import { cityGenerationMilli } from './waste.ts';

const DAYS = BALANCE.time.daysPerMonth;
const ROW = HIGHWAY_ROW + 1;

interface Town {
  state: GameState;
  house: Building;
  recycling: Building;
}

/**
 * A town past its first month that meets every condition (a police station, a park, a landfill block, a gas plant,
 * a recycling centre): homes, shops and factories by the highway under a coal and a gas plant, a pump, a clinic
 * in reach of the homes. Supply is ample, so no ordinance changes who has power or water.
 */
function town(): Town {
  const state = blankGame();
  stampPlant(state); // coal (26..29, 0..3)
  stampPlaceable(state, 'gas_plant', 20, 0);
  stampPlaceable(state, 'water_pump', 30, HIGHWAY_ROW - 1);
  stampPlaceable(state, 'water_pump', 31, HIGHWAY_ROW - 1);
  for (let x = 0; x < 10; x++) stampBuilding(state, { kind: 'R', x, y: ROW, stage: 2 });
  for (let x = 0; x < 6; x++) stampBuilding(state, { kind: 'R', x, y: ROW + 1, stage: 2 });
  for (let x = 10; x < 13; x++) stampBuilding(state, { kind: 'C', x, y: ROW, stage: 2 });
  for (let x = 13; x < 15; x++) stampBuilding(state, { kind: 'I', x, y: ROW, stage: 2 });
  stampPlaceable(state, 'police_post', 15, ROW);
  stampPlaceable(state, 'park', 16, ROW);
  const recycling = stampPlaceable(state, 'recycling_center', 17, ROW);
  stampPlaceable(state, 'clinic', 6, ROW + 1);
  wire(state); // P4-01, P4-02: power lines and pipes, not the roads
  state.tick = DAYS + 10; // month 2: ordinances are open
  expect(run(state, { type: 'zoneLandfill', rect: { x: 22, y: ROW, w: 2, h: 2 } }).result.ok).toBe(true);
  const house = state.buildings.find((b) => b.kind === 'R' && b.x === 3 && b.y === ROW)!;
  return { state, house, recycling };
}

/** The sum of the demand targets of `types` the next close would compute. */
function typeTargets(t: Town, types: readonly DeveloperType[]): number {
  const why = explainDemand(t.state);
  let sum = 0;
  for (const z of ['C', 'I'] as const) for (const k of why.zones[z].types) if (types.includes(k.type)) sum += k.target;
  return sum;
}

/** What each ordinance effect moves, read the way its system reads it at the close. */
const QUANTITIES = {
  /** A home's crime (`cityCrime`: desirability, maps, risks). */
  crime: (t: Town) => cityCrime(t.state).byId.get(t.house.id)!,
  /** A home's flammability (`fireHazard`: the fires of step 6). */
  flammability: (t: Town) => fireHazard(t.state).flammability.get(t.house.id)!,
  /** Air on a tile beside the coal plant (`airField`: the pollution layer and desirability of step 7). */
  air: (t: Town) => airAt(t.state, 25, ROW),
  /** Air on the recycling centre (the waste plants' share, Landfill Gas Recovery). */
  wasteAir: (t: Town) => airAt(t.state, t.recycling.x + 1, t.recycling.y),
  /** Waste the city generates a month (`cityGenerationMilli`: the waste step 4). */
  garbage: (t: Town) => cityGenerationMilli(t.state),
  /** What consumers draw (the networks, recomputed at once by the command, P3-D22). */
  power: (t: Town) => recomputeUtilities(t.state).power.demand,
  water: (t: Town) => recomputeUtilities(t.state).water.demand,
  /** A home's health after one step of the social step 5 (its target × the health ordinances). */
  health: (t: Town) => {
    const before = t.house.health;
    updateHealth(t.state, allocateServices(t.state));
    const after = t.house.health;
    t.house.health = before;
    return after;
  },
  /** The demand targets of the economy step 8 (`computeDemand`) by developer type (P5-04: the ordinances act by type). */
  demandCs: (t: Town) => typeTargets(t, ['Cs1', 'Cs2', 'Cs3']),
  demandCo: (t: Town) => typeTargets(t, ['Co2', 'Co3']),
  demandIA: (t: Town) => typeTargets(t, ['IA']),
  demandID: (t: Town) => typeTargets(t, ['ID']),
  demandIM: (t: Town) => typeTargets(t, ['IM']),
  // IHT: no demand without educated residents (AP-39) — its factors are checked in ordinances.test.ts.
} as const satisfies Record<string, (t: Town) => number>;

type Quantity = keyof typeof QUANTITIES;

function measure(t: Town): Record<Quantity, number> {
  const out = {} as Record<Quantity, number>;
  for (const q of Object.keys(QUANTITIES) as Quantity[]) out[q] = QUANTITIES[q](t);
  return out;
}

/** Each ordinance, the quantities it moves and which way (−1 down, +1 up); every other quantity stays (GAME_DESIGN §6). */
const EFFECTS: Record<OrdinanceId, Partial<Record<Quantity, 1 | -1>>> = {
  clean_air: { air: -1, wasteAir: -1, demandID: -1 },
  cpr_training: { health: 1 },
  curfew: { crime: -1 },
  emission_checks: { air: -1, wasteAir: -1 },
  free_clinics: { health: 1 },
  gambling: { crime: 1 },
  landfill_gas: { wasteAir: -1 },
  neighborhood_watch: { crime: -1 },
  paper_reduction: { garbage: -1, demandCo: -1 },
  power_saving: { power: -1, demandID: -1, demandIM: -1 },
  smoke_detectors: { flammability: -1 },
  tire_recycling: { garbage: -1 },
  tourism_promotion: { demandCs: 1 },
  trash_presort: { garbage: -1 },
  water_saving: { water: -1, demandIA: -1, demandID: -1, demandIM: -1 },
  youth_sports: { crime: -1 },
};

describe('every ordinance acts in its own system (K07, P3-11)', () => {
  it('the town meets every condition and has something for each quantity to move', () => {
    const t = town();
    for (const id of ORDINANCE_IDS) expect(ordinanceAvailability(t.state, id), id).toMatchObject({ available: true });
    const q = measure(t);
    for (const [name, value] of Object.entries(q)) expect(value, name).not.toBe(0);
    expect(Object.keys(EFFECTS).sort()).toEqual([...ORDINANCE_IDS].sort());
  });

  it.each(ORDINANCE_IDS.map((id) => [id]))('%s: enacting moves its quantity the right way, repealing brings it back', (id) => {
    const t = town();
    const before = measure(t);
    expect(run(t.state, { type: 'enactOrdinance', id }).result.ok).toBe(true);
    const during = measure(t);
    const moves = EFFECTS[id];
    for (const q of Object.keys(QUANTITIES) as Quantity[]) {
      const way = moves[q];
      if (way === undefined) expect(during[q], `${q} stays`).toBe(before[q]);
      else if (way < 0) expect(during[q], `${q} falls`).toBeLessThan(before[q]);
      else expect(during[q], `${q} rises`).toBeGreaterThan(before[q]);
    }
    expect(run(t.state, { type: 'repealOrdinance', id }).result.ok).toBe(true);
    expect(measure(t)).toEqual(before);
  });

  it('gambling also brings 100 a month: the income line of the close', () => {
    const t = town();
    run(t.state, { type: 'enactOrdinance', id: 'gambling' });
    while (t.state.tick % DAYS !== 0) stepTick(t.state);
    expect(t.state.economy.lastMonth!.gambling).toBe(100);
  });

  it('the month close reads them: one close with all 15 in force against the same town without', () => {
    const plain = town();
    const ruled = town();
    for (const id of ORDINANCE_IDS) expect(run(ruled.state, { type: 'enactOrdinance', id }).result.ok, id).toBe(true);
    const close = (t: Town): SimEvent[] => {
      const events: SimEvent[] = [];
      while (t.state.tick % DAYS !== 0) events.push(...stepTick(t.state).events);
      return events;
    };
    /** Milli-units generated in the close: whole units of the report and what the buildings carry over. */
    const generated = (t: Town, events: SimEvent[]): number => {
      const report = events.find((e) => e.kind === 'wasteReport');
      let carried = 0;
      for (const b of t.state.buildings) carried += b.wasteRemainder;
      return report?.kind === 'wasteReport' ? report.report.generated * 1000 + carried : NaN;
    };
    const [a, b] = [close(plain), close(ruled)];
    expect(generated(ruled, b)).toBeLessThan(generated(plain, a)); // step 4: garbage × 0.90 × 0.97²
    expect(ruled.house.health).toBeGreaterThan(plain.house.health); // step 5: the health target × 1.21
    const tile = ROW * plain.state.world.width + 25;
    expect(ruled.state.world.pollution[tile]).toBeLessThan(plain.state.world.pollution[tile]!); // step 7: air × 0.81
    // Step 8: demand ordinances — on the types of the zone (P5-03: the bars may sit at their clamp).
    const zoneSum = (t: Town, zone: 'C' | 'I') => zoneTypes(zone).reduce((a, type) => a + t.state.economy.typeDemand[type], 0);
    expect(zoneSum(ruled, 'I')).toBeLessThan(zoneSum(plain, 'I'));
    expect(zoneSum(ruled, 'C')).toBeLessThan(zoneSum(plain, 'C'));
    expect(ruled.state.economy.lastMonth!.gambling).toBe(100);
    expect(ruled.state.stats.powerDemand).toBeLessThan(plain.state.stats.powerDemand);
    expect(ruled.state.stats.waterDemand).toBeLessThan(plain.state.stats.waterDemand);
    const crime = (t: Town) => cityCrime(t.state).byId.get(t.house.id)!;
    expect(crime(ruled)).toBeGreaterThan(crime(plain)); // 0.95³ · 1.20 ≈ 1.03: gambling outweighs the other three
  });
});
