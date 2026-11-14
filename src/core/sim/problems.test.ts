import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import type { CityProblem, CoverageGap } from '../contracts.ts';
import { hashState } from '../hash.ts';
import { blankGame, HIGHWAY_ROW, stampBuilding } from '../rules/test-helpers.ts';
import type { GameState } from '../state.ts';
import { isZoneKey, type ServiceKind } from '../types.ts';
import { stageKeyOf, type Building } from '../world/buildings.ts';
import { diagnosticsContext } from './diagnostics.ts';
import { civic, troubleTown } from './diagnostics-fixtures.ts';
import { capacityOf } from './economy.ts';
import { hasRoadAccess } from './growth-rules.ts';
import { lot, pinDemand, roadColumn } from './growth-fixtures.ts';
import { cityProblems } from './problems.ts';
import { allocateServices } from './services.ts';
import { recomputeUtilities } from './utilities.ts';

const FREE = BALANCE.waste.street.freePerBuilding;

function problems(state: GameState): CityProblem[] {
  return cityProblems(state, diagnosticsContext(state));
}

function find(list: readonly CityProblem[], code: CityProblem['code'], extra: Partial<CityProblem> = {}): CityProblem {
  const p = list.find((x) => x.code === code && Object.entries(extra).every(([k, v]) => x[k as keyof CityProblem] === v));
  if (!p) throw new Error(`no ${code} ${JSON.stringify(extra)} in ${list.map((x) => `${x.code}/${x.service}/${x.reason}`).join(', ')}`);
  return p;
}

function people(b: Building): number {
  return b.state === 'active' && isZoneKey(b.kind) ? capacityOf(b.kind, stageKeyOf(b)) : 0;
}

/** Independent count straight from the allocation: buildings, people and unserved units with `gap`. */
function gapCount(state: GameState, service: ServiceKind, gap: CoverageGap): { count: number; affected: number; amount: number } {
  const a = allocateServices(state)[service];
  let count = 0;
  let affected = 0;
  let amount = 0;
  for (const c of a.consumers) {
    if (c.gap !== gap) continue;
    count += 1;
    affected += people(state.buildingIndex.get(c.id)!);
    amount += c.demand - c.served;
  }
  return { count, affected, amount };
}

describe('cityProblems (P2-11)', () => {
  it('each cause is one entry whose counts equal an independent count of the allocation', () => {
    const { state } = troubleTown();
    const list = problems(state);
    for (const [code, gap] of [
      ['service_over_capacity', 'over_capacity'],
      ['service_out_of_range', 'out_of_range'],
    ] as const) {
      for (const service of ['police', 'fire', 'education', 'health'] as const) {
        const expected = gapCount(state, service, gap);
        const entries = list.filter((p) => p.code === code && p.service === service);
        if (expected.count === 0) {
          expect(entries, `${code} ${service}`).toEqual([]);
          continue;
        }
        expect(entries, `${code} ${service}`).toHaveLength(1);
        expect({ count: entries[0]!.count, affected: entries[0]!.affected, amount: entries[0]!.amount }, `${code} ${service}`).toEqual(expected);
      }
    }
    // At 10% the police station has 250 places: 5 of the 20 houses next to it (45 residents each) are
    // served in full, one partly, 14 not at all; the southern 6 are out of its reach.
    expect(find(list, 'service_over_capacity', { service: 'police' })).toMatchObject({ count: 15, affected: 15 * 45, amount: 20 * 45 - 250 });
    expect(find(list, 'service_out_of_range', { service: 'police' }).count).toBe(6);
    // No fire station at all: every house.
    expect(find(list, 'service_out_of_range', { service: 'fire' })).toMatchObject({ count: 26, affected: 26 * 45 });
    // One entry per (code, service, reason): never one per building.
    const keys = list.map((p) => `${p.code}/${p.service}/${p.reason}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('a stopped facility is its own cause by reason, with the people it leaves without service', () => {
    const { state } = troubleTown();
    const list = problems(state);
    const road = find(list, 'facility_not_working', { reason: 'no_road' });
    const unfunded = find(list, 'facility_not_working', { reason: 'unfunded' });
    expect(road.count).toBe(1);
    expect(unfunded.count).toBe(1);
    // Every consumer the allocation leaves `not_working` is counted under the reason of the stopped
    // facility that reaches it: the school (no road) for education, the hospital (unfunded) for health.
    const education = gapCount(state, 'education', 'not_working');
    const health = gapCount(state, 'health', 'not_working');
    expect(education.count).toBeGreaterThan(0);
    expect(health.count).toBeGreaterThan(0);
    expect(road.affected).toBe(education.affected);
    expect(unfunded.affected).toBe(health.affected);
    expect(road.actions).toEqual([{ kind: 'build', target: 'road' }]);
    expect(unfunded.actions).toEqual([{ kind: 'funding', department: 'health' }]);
    expect(road.exampleTile).not.toBeNull();
  });

  it('different causes have different fixes: places, reach, road, power, water, funding, landfill', () => {
    const { state } = troubleTown();
    const list = problems(state);
    // Short of places at 10% funding: more funding first, then another station.
    expect(find(list, 'service_over_capacity', { service: 'police' }).actions).toEqual([
      { kind: 'funding', department: 'police' },
      { kind: 'build', target: 'police_station' },
    ]);
    // Out of reach: a station closer, funding would not help.
    expect(find(list, 'service_out_of_range', { service: 'police' }).actions).toEqual([{ kind: 'build', target: 'police_station' }]);
    // Full landfills: more landfill or burning; the count is the buildings over the harmless backlog.
    const waste = find(list, 'waste_landfill_full');
    const over = state.buildings.filter((b) => isZoneKey(b.kind) && b.waste > FREE && hasRoadAccess(state, b));
    expect(waste).toMatchObject({ count: over.length, affected: over.reduce((s, b) => s + people(b), 0), amount: 6 * 12 });
    expect(waste.actions[0]).toEqual({ kind: 'build', target: 'landfill' });
    expect(waste.detail.tiles).toBe(4);

    // Without water and power the fixes are a pump and a plant.
    const dry = blankGame();
    stampBuilding(dry, { kind: 'power_plant', x: 28, y: HIGHWAY_ROW - 2, w: 2, h: 2 });
    civic(dry, 'fire_station', 2, HIGHWAY_ROW + 1);
    recomputeUtilities(dry);
    expect(find(problems(dry), 'facility_not_working', { reason: 'no_water' }).actions).toEqual([{ kind: 'build', target: 'water_pump' }]);
    const dark = blankGame();
    civic(dark, 'fire_station', 2, HIGHWAY_ROW + 1);
    recomputeUtilities(dark);
    expect(find(problems(dark), 'facility_not_working', { reason: 'no_power' }).actions).toEqual([{ kind: 'build', target: 'power_plant' }]);
  });

  it('waste causes: no funding, nowhere to take it, short capacity; landfills filling up', () => {
    const { state } = troubleTown();
    state.economy.funding.waste = 0;
    expect(find(problems(state), 'waste_unfunded').actions).toEqual([{ kind: 'funding', department: 'waste' }]);
    state.economy.funding.waste = 100;
    state.waste.landfill = [];
    // Empty landfills with room: the intake (4 tiles) is short of what 26 houses make? Not here: the
    // backlog shrinks, still a capacity problem until it is gone.
    expect(problems(state).some((p) => p.code === 'waste_capacity')).toBe(true);
    for (const i of state.world.zone.keys()) if (state.world.zone[i] === 4) state.world.zone[i] = 0;
    expect(find(problems(state), 'waste_no_handling').actions[0]).toEqual({ kind: 'build', target: 'landfill' });

    // No street waste, landfills almost full: a note before the streets fill up.
    const town = troubleTown();
    for (const b of town.far) b.waste = 0;
    town.state.waste.landfill = town.state.waste.landfill.map((c) => ({ ...c, stored: BALANCE.waste.landfill.capacityPerTile - 5 }));
    const filling = find(problems(town.state), 'landfill_filling');
    expect(filling).toMatchObject({ count: 4, amount: 20, severity: 'info' });
    expect(filling.detail.months).toBeLessThan(12);
  });

  it('density: buildings at the top stage of a low or medium lot while their zone has demand', () => {
    const state = blankGame();
    roadColumn(state, 10, HIGHWAY_ROW + 1, 20);
    lot(state, 11, 8, { level: 1, density: 'low' });
    lot(state, 11, 9, { level: 2, density: 'medium' });
    lot(state, 11, 10, { level: 1, density: 'high' });
    pinDemand(state, { R: 50 });
    const p = find(problems(state), 'density_limit');
    expect(p).toMatchObject({ count: 2, detail: { low: 1, medium: 1 }, actions: [{ kind: 'build', target: 'density' }] });
    pinDemand(state, { R: -20 });
    expect(problems(state).some((x) => x.code === 'density_limit')).toBe(false);
  });

  it('money and the transition come first; ranking by people affected; nothing changes the state', () => {
    const { state } = troubleTown();
    state.economy.funds = -500;
    state.adaptation = { startTick: state.tick - 30, endTick: state.tick + 300 };
    const before = hashState(state);
    const list = problems(state);
    expect(hashState(state)).toBe(before);
    expect(list.slice(0, 2).map((p) => p.code)).toEqual(['funds_negative', 'adaptation']);
    expect(list[1]!.detail.scale).toBeCloseTo(30 / 330, 6);
    const districts = list.filter((p) => !p.cityWide);
    for (let k = 1; k < districts.length; k++) expect(districts[k - 1]!.affected).toBeGreaterThanOrEqual(districts[k]!.affected);
  });

  it('below the penalty ramp (no services needed before 1 000 residents) service gaps are notes', () => {
    const { state } = troubleTown();
    expect(find(problems(state), 'service_out_of_range', { service: 'fire' }).severity).toBe('warning');
    state.stats.population = 900;
    const list = problems(state);
    expect(find(list, 'service_out_of_range', { service: 'fire' }).severity).toBe('info');
    expect(find(list, 'service_over_capacity', { service: 'police' }).severity).toBe('info');
    // A stopped facility is still a warning: it costs upkeep for nothing.
    expect(find(list, 'facility_not_working', { reason: 'unfunded' }).severity).toBe('warning');
  });

  it('an empty city has no problem, and a service nobody needs is not a problem either', () => {
    const state = blankGame();
    expect(problems(state)).toEqual([]);
    stampBuilding(state, { kind: 'power_plant', x: 28, y: HIGHWAY_ROW - 2, w: 2, h: 2 });
    stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
    civic(state, 'police_station', 2, HIGHWAY_ROW + 1);
    recomputeUtilities(state);
    expect(problems(state)).toEqual([]);
  });
});
