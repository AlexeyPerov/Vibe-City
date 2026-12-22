import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { DEFAULT_POWER_KIND, DEFAULT_WATER_KIND, placeableSpec } from '../config/civic.ts';
import type { CityProblem, CoverageGap } from '../contracts.ts';
import { hashState } from '../hash.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, stampPlaceable, stampPlant, wire } from '../rules/test-helpers.ts';
import type { GameState } from '../state.ts';
import { isZoneKey, ZoneType, type AllocatedService, type BuildingStage } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { setZone } from '../world/density.ts';
import { idx } from '../world/world.ts';
import { coverageField, footprintStrength } from './coverage-field.ts';
import { diagnosticsContext } from './diagnostics.ts';
import { forecast } from './forecast.ts';
import { civic, troubleTown, type TroubleTown } from './diagnostics-fixtures.ts';
import { capacityOf, maxStageOf } from './stages.ts';
import { hasRoadAccess, stageRequires } from './growth-rules.ts';
import { lot, openStages, pinDemand, roadColumn, setDesirability, zoneRect } from './growth-fixtures.ts';
import { causeKey, cityProblems, isServiceNote } from './problems.ts';
import { allocateServices, serviceDemandOf } from './services.ts';
import { producerSupply } from './resources.ts';
import { consumptionOf, recomputeUtilities } from './utilities.ts';
import { applyDepartmentFunding } from '../rules/cmd-finance.ts';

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
  return b.state === 'active' && isZoneKey(b.kind) ? capacityOf(b) : 0;
}

/**
 * Independent count of R/C/I on the roads whose stage needs `resource` (`stageRequires`) and do not get it (the
 * layer at their anchor), and their people.
 */
function lacking(state: GameState, resource: 'power' | 'water'): { count: number; affected: number } {
  let count = 0;
  let affected = 0;
  for (const b of state.buildings) {
    // Every stage that needs the resource (P3-08: power from stage 1; P5-02: water above the developer's dry stage), drawing some or not.
    if (!isZoneKey(b.kind) || b.state !== 'active' || !hasRoadAccess(state, b) || !stageRequires(b, resource)) continue;
    if (state.world[resource][b.y * state.world.width + b.x] === 1) continue;
    count += 1;
    affected += people(b);
  }
  return { count, affected };
}

/** Independent count of a field service (P3-06): R/C/I with a road and no strength on the footprint; the amount is their people. */
function unreached(state: GameState, service: 'police' | 'fire'): { count: number; affected: number; amount: number } {
  const field = coverageField(state, service);
  let count = 0;
  let affected = 0;
  for (const b of state.buildings) {
    if (b.state !== 'active' || !isZoneKey(b.kind) || !hasRoadAccess(state, b) || footprintStrength(field, b) > 0) continue;
    count += 1;
    affected += people(b);
  }
  return { count, affected, amount: affected };
}

/** Independent count straight from the allocation: buildings, people and unserved units with `gap`. */
function gapCount(state: GameState, service: AllocatedService, gap: CoverageGap): { count: number; affected: number; amount: number } {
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

/** Patients the 20 houses next to the clinic ask for. */
function nearPatients(town: TroubleTown): number {
  return town.near.reduce((n, b) => n + serviceDemandOf(b, 'health'), 0);
}

/** Places the clinic of the trouble town has at its staff funding (linear: 50 at 10 %). */
function clinicPlaces(town: TroubleTown): number {
  return Math.floor((placeableSpec('clinic').places * town.hospital.funding) / 100);
}

/**
 * The trouble town with its clinic short of places. P5-02: SC4 lot capacities (AP-47) — a 1×1 house of stage 3 holds
 * far fewer residents than proto-4's, so at 10 % the clinic no longer runs short; its staff funding goes down to the
 * whole percent that gives it about half the patients of the 20 houses next to it.
 */
function crowdedTown(): TroubleTown {
  const town = troubleTown();
  town.hospital.funding = Math.max(1, Math.floor((nearPatients(town) / 2) * 100 / placeableSpec('clinic').places));
  expect(clinicPlaces(town)).toBeGreaterThan(0);
  expect(clinicPlaces(town)).toBeLessThan(nearPatients(town));
  return town;
}

/** Residents of the houses of the trouble town. */
function residents(list: readonly Building[]): number {
  return list.reduce((n, b) => n + people(b), 0);
}

describe('cityProblems (P2-11)', () => {
  it('each cause is one entry whose counts equal an independent count of the allocation', () => {
    const town = crowdedTown();
    const { state } = town;
    const list = problems(state);
    const services = allocateServices(state);
    for (const [code, gap] of [
      ['service_over_capacity', 'over_capacity'],
      ['service_out_of_range', 'out_of_range'],
    ] as const) {
      for (const service of ['education', 'health'] as const) {
        const expected = gapCount(state, service, gap);
        // Out of reach of every facility: `service_missing` when the city has none of the service.
        const listed = code === 'service_out_of_range' && services[service].facilities.length === 0 ? 'service_missing' : code;
        const entries = list.filter((p) => p.code === listed && p.service === service);
        if (expected.count === 0) {
          expect(entries, `${code} ${service}`).toEqual([]);
          continue;
        }
        expect(entries, `${code} ${service}`).toHaveLength(1);
        expect({ count: entries[0]!.count, affected: entries[0]!.affected, amount: entries[0]!.amount }, `${code} ${service}`).toEqual(expected);
      }
    }
    // The clinic has fewer places than the 20 houses next to it ask for: the patients it cannot take are the
    // amount; the southern 6 are out of its reach (14.4 tiles, P3-07).
    const over = find(list, 'service_over_capacity', { service: 'health' });
    expect(over.count).toBeGreaterThan(0);
    expect(over.count).toBeLessThanOrEqual(town.near.length);
    expect(over.amount).toBe(nearPatients(town) - clinicPlaces(town));
    expect(find(list, 'service_out_of_range', { service: 'health' }).count).toBe(town.far.length);
    // Police has no places (P3-05): no overload; the unfunded station would reach every house, so they all
    // count under its stop, none as out of reach.
    expect(list.some((p) => p.service === 'police')).toBe(false);
    // No fire station at all: every house, as "none yet" rather than "out of reach" (playtest observation 2);
    // fire has no places either (P3-06): the amount is their people.
    const houses = [...town.near, ...town.far];
    expect(find(list, 'service_missing', { service: 'fire' })).toMatchObject({ count: 26, affected: residents(houses), amount: residents(houses) });
    expect(list.some((p) => p.code === 'service_over_capacity' && p.service === 'fire')).toBe(false);
    expect(list.some((p) => p.code === 'service_out_of_range' && p.service === 'fire')).toBe(false);
    // One entry per (code, service, reason): never one per building.
    const keys = list.map((p) => `${p.code}/${p.service}/${p.reason}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('a stopped facility is its own cause by reason, with the people it leaves without service', () => {
    const town = troubleTown();
    const { state } = town;
    const houses = residents([...town.near, ...town.far]);
    const list = problems(state);
    const road = find(list, 'facility_not_working', { reason: 'no_road' });
    const unfunded = find(list, 'facility_not_working', { reason: 'unfunded' });
    // The park without a road; the unfunded police station and the school at 0 % (it would work without a road, P3-07).
    expect(road.count).toBe(1);
    expect(unfunded.count).toBe(2);
    // Every consumer the allocation leaves `not_working` is counted under the reason of the stopped
    // facility that reaches it: the school for education (all 26 houses within its catalog radius of 24);
    // every house the unfunded police station's field would reach at full funding for police (P3-05) — all 26.
    const education = gapCount(state, 'education', 'not_working');
    expect(education.count).toBe(26);
    expect(unfunded).toMatchObject({ affected: houses, detail: { buildings: 26 } });
    expect(unfunded.amount).toBe(education.amount + houses);
    // A park serves nobody: it stands for nothing but its upkeep.
    expect(road).toMatchObject({ affected: 0, detail: { buildings: 0 } });
    expect(road.actions).toEqual([{ kind: 'build', target: 'road' }]);
    expect(unfunded.actions).toEqual([
      { kind: 'funding', department: 'education' },
      { kind: 'funding', department: 'police' },
    ]);
    expect(road.exampleTile).not.toBeNull();
  });

  it('different causes have different fixes: places, reach, road, power, water, funding, landfill', () => {
    const { state } = crowdedTown();
    const list = problems(state);
    // Short of places at low funding: more funding first, then another clinic.
    expect(find(list, 'service_over_capacity', { service: 'health' }).actions).toEqual([
      { kind: 'funding', department: 'health' },
      { kind: 'build', target: 'clinic' },
    ]);
    // Out of reach: a clinic closer, funding would not help.
    expect(find(list, 'service_out_of_range', { service: 'health' }).actions).toEqual([{ kind: 'build', target: 'clinic' }]);
    // Full landfills: more landfill or burning; the count is the buildings over the harmless backlog.
    const waste = find(list, 'waste_landfill_full');
    const over = state.buildings.filter((b) => isZoneKey(b.kind) && b.waste > FREE && hasRoadAccess(state, b));
    expect(waste).toMatchObject({ count: over.length, affected: over.reduce((s, b) => s + people(b), 0), amount: 6 * 12 });
    expect(waste.actions[0]).toEqual({ kind: 'build', target: 'landfill' });
    expect(waste.detail.tiles).toBe(4);

    // Without power the fix is a plant (a recycling centre needs a road and power, P3-09; without water it works,
    // as a clinic does without either, P3-07).
    const dry = blankGame();
    stampPlant(dry);
    civic(dry, 'recycling_center', 2, HIGHWAY_ROW + 1);
    civic(dry, 'clinic', 6, HIGHWAY_ROW + 1);
    wire(dry);
    expect(problems(dry).some((p) => p.code === 'facility_not_working')).toBe(false);
    const dark = blankGame();
    civic(dark, 'recycling_center', 2, HIGHWAY_ROW + 1);
    wire(dark);
    expect(find(problems(dark), 'facility_not_working', { reason: 'no_power' }).actions).toEqual([{ kind: 'build', target: DEFAULT_POWER_KIND }]);
  });

  it('no facility of a service at all is its own cause; one far away turns it into "out of reach"', () => {
    const { state } = troubleTown();
    const missing = find(problems(state), 'service_missing', { service: 'fire' });
    const expected = unreached(state, 'fire');
    expect({ count: missing.count, affected: missing.affected, amount: missing.amount }).toEqual(expected);
    expect(missing.actions).toEqual([{ kind: 'build', target: 'fire_station' }]);
    // A fire station (1×2) by the highway, left of the plant: its field (radius 24) reaches the northern
    // houses; the southern ones are now out of its reach.
    civic(state, 'fire_station', 25, 0);
    const list = problems(state);
    expect(list.some((p) => p.code === 'service_missing')).toBe(false);
    const range = find(list, 'service_out_of_range', { service: 'fire' });
    expect({ count: range.count, affected: range.affected, amount: range.amount }).toEqual(unreached(state, 'fire'));
    expect(range.count).toBeGreaterThan(0);
    expect(range.count).toBeLessThan(missing.count);
  });

  it('a landfill without a road is named as the cause of short collection, with the road as the first fix', () => {
    const { state } = troubleTown();
    state.waste.landfill = [];
    expect(find(problems(state), 'waste_capacity').detail).toMatchObject({ noRoad: 0, noRoadIntake: 0 });
    expect(find(problems(state), 'waste_capacity').actions[0]).not.toEqual({ kind: 'build', target: 'road' });
    // Three more tiles far from any road: they take nothing.
    for (const x of [20, 21, 22]) setZone(state.world, 26 * state.world.width + x, ZoneType.Landfill);
    let noRoad = 0;
    for (let i = 0; i < state.world.zone.length; i++) if (state.world.zone[i] === ZoneType.Landfill && state.world.access[i] !== 1) noRoad += 1;
    expect(noRoad).toBe(3);
    const p = find(problems(state), 'waste_capacity');
    expect(p.detail).toMatchObject({ noRoad, noRoadIntake: noRoad * BALANCE.sanitation.landfill.intakePerTile, tiles: 7 });
    expect(p.actions[0]).toEqual({ kind: 'build', target: 'road' });
    // What the tiles would take follows the waste funding, as their month limit does.
    applyDepartmentFunding(state, 'waste', 50);
    expect(find(problems(state), 'waste_capacity').detail.noRoadIntake).toBe(noRoad * 25);
  });

  it('waste causes: no funding, nowhere to take it, short capacity; landfills filling up', () => {
    const { state } = troubleTown();
    applyDepartmentFunding(state, 'waste', 0);
    expect(find(problems(state), 'waste_unfunded').actions).toEqual([{ kind: 'funding', department: 'waste' }]);
    applyDepartmentFunding(state, 'waste', 100);
    state.waste.landfill = [];
    // Empty landfills with room: the intake (4 tiles) is short of what 26 houses make? Not here: the
    // backlog shrinks, still a capacity problem until it is gone.
    expect(problems(state).some((p) => p.code === 'waste_capacity')).toBe(true);
    for (const i of state.world.zone.keys()) if (state.world.zone[i] === 4) state.world.zone[i] = 0;
    expect(find(problems(state), 'waste_no_handling').actions[0]).toEqual({ kind: 'build', target: 'landfill' });

    // No street waste, landfills almost full: a note before the streets fill up.
    const town = troubleTown();
    for (const b of town.far) b.waste = 0;
    town.state.waste.landfill = town.state.waste.landfill.map((c) => ({ ...c, stored: BALANCE.sanitation.landfill.capacityPerTile - 5 }));
    const filling = find(problems(town.state), 'landfill_filling');
    expect(filling).toMatchObject({ count: 4, amount: 20, severity: 'info' });
    expect(filling.detail.months).toBeLessThan(12);
  });

  it('power and water: buildings without them, lots waiting for them, and utilities that do not work', () => {
    // No working power plant: one stands off the roads, a pump on the highway has no power. Every house lacks
    // power (proto-3 P3-08: stage 1 too), stage 4 and 5 water as well (P5-02: R2 needs water above stage 3, X38).
    const state = blankGame();
    roadColumn(state, 10, HIGHWAY_ROW + 1, 20);
    const plant = stampPlaceable(state, 'coal_plant', 20, 25);
    const pump = stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
    const wet: Building[] = [];
    for (let y = 6; y <= 9; y++) wet.push(lot(state, 11, y, { stage: 4 }));
    for (const y of [10, 11]) wet.push(lot(state, 11, y, { stage: 5 }));
    const dry: Building[] = [];
    for (let y = 6; y <= 10; y++) dry.push(lot(state, 9, y, { stage: 1 }));
    setDesirability(state, 60, 9, 6, 1, 5);
    pinDemand(state, { R: 50 });
    state.tick = 13 * 30;
    wire(state);
    const list = problems(state);

    const power = find(list, 'power_shortage');
    const without = lacking(state, 'power');
    expect(without.count).toBe(11);
    expect(power).toMatchObject({
      severity: 'warning',
      count: without.count,
      affected: residents(wet) + residents(dry),
      amount: state.stats.powerDemand,
      detail: { without: 11, waiting: 0, lots: 0, supply: 0, demand: state.stats.powerDemand },
      actions: [{ kind: 'build', target: DEFAULT_POWER_KIND }],
    });
    const water = find(list, 'water_shortage');
    expect(water).toMatchObject({ count: 6, affected: residents(wet), detail: { without: lacking(state, 'water').count, waiting: 0 } });
    expect(lacking(state, 'water').count).toBe(6);

    const road = find(list, 'utility_not_working', { reason: 'no_road' });
    expect(road).toMatchObject({ count: 1, affected: power.affected, detail: { plants: 1, pumps: 0 }, actions: [{ kind: 'build', target: 'road' }] });
    expect(road.exampleTile).toBe(plant.y * state.world.width + plant.x);
    const dark = find(list, 'utility_not_working', { reason: 'no_power' });
    expect(dark).toMatchObject({ count: 1, affected: water.affected, detail: { plants: 0, pumps: 1 }, actions: [{ kind: 'build', target: DEFAULT_POWER_KIND }] });
    expect(dark.exampleTile).toBe(pump.y * state.world.width + pump.x);
    // The largest houses are the example.
    expect([10, 11].map((y) => y * state.world.width + 11)).toContain(power.exampleTile);
  });

  it('a power plant at 0% of its own funding makes nothing: a utility not working, its fix the budget (P3-10)', () => {
    const state = blankGame();
    roadColumn(state, 10, HIGHWAY_ROW + 1, 20);
    const plant = stampPlant(state);
    lot(state, 11, 8, { stage: 1 });
    wire(state);
    expect(problems(state).some((p) => p.code === 'utility_not_working')).toBe(false);
    plant.funding = 0;
    wire(state);
    const off = find(problems(state), 'utility_not_working', { reason: 'unfunded' });
    expect(off).toMatchObject({ count: 1, detail: { plants: 1, pumps: 0 }, actions: [{ kind: 'budget', tab: 'overview' }] });
    expect(off.exampleTile).toBe(plant.y * state.world.width + plant.x);
    expect(find(problems(state), 'power_shortage').detail).toMatchObject({ supply: 0, without: 1 });
  });

  it('zoned lots wait for power: nothing is built without it (proto-3 §7)', () => {
    const state = blankGame();
    roadColumn(state, 10, HIGHWAY_ROW + 1, 20);
    zoneRect(state, 'R', 8, 6, 2, 6);
    setDesirability(state, 60, 8, 6, 2, 6);
    pinDemand(state, { R: 50 });
    wire(state);
    expect(find(problems(state), 'power_shortage')).toMatchObject({
      severity: 'info',
      count: 0,
      affected: 0,
      exampleTile: 6 * state.world.width + 8,
      detail: { without: 0, waiting: 0, lots: 12, supply: 0 },
      actions: [{ kind: 'build', target: DEFAULT_POWER_KIND }],
    });
    stampPlant(state);
    wire(state);
    expect(problems(state).some((p) => p.code === 'power_shortage')).toBe(false);
  });

  it('water: buildings without it, growth waiting for it, then a pump ends the entry; a shortage counts what the network leaves out', () => {
    const state = blankGame();
    roadColumn(state, 10, HIGHWAY_ROW + 1, 20);
    stampPlant(state);
    const wet: Building[] = [];
    for (let y = 6; y <= 8; y++) wet.push(lot(state, 11, y, { stage: 5 }));
    for (let y = 6; y <= 9; y++) wet.push(lot(state, 9, y, { stage: 4 }));
    setDesirability(state, 60, 9, 6, 1, 4);
    pinDemand(state, { R: 50 });
    state.tick = 13 * 30;
    wire(state);
    let list = problems(state);
    expect(list.some((p) => p.code === 'power_shortage' || p.code === 'utility_not_working')).toBe(false);
    // Stage 4 needs water too (P5-02: R2 above its dry stage 3, X38): all seven lose their stage.
    expect(find(list, 'water_shortage')).toMatchObject({
      severity: 'warning',
      count: 3 + 4,
      affected: residents(wet),
      detail: { without: 7, waiting: 0, supply: 0 },
      actions: [{ kind: 'build', target: DEFAULT_WATER_KIND }],
    });
    stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
    wire(state);
    list = problems(state);
    expect(list.some((p) => p.code === 'water_shortage')).toBe(false);

    // Only growth waiting (nobody without): a note, not a warning — stage 3 waits for the water of stage 4.
    const calm = blankGame();
    roadColumn(calm, 10, HIGHWAY_ROW + 1, 20);
    stampPlant(calm);
    for (let y = 6; y <= 9; y++) lot(calm, 9, y, { stage: 3 });
    setDesirability(calm, 60, 9, 6, 1, 4);
    pinDemand(calm, { R: 50 });
    openStages(calm); // stage 4 open by population (P5-03): only water holds it
    calm.tick = 13 * 30;
    wire(calm);
    expect(find(problems(calm), 'water_shortage')).toMatchObject({ severity: 'info', count: 4, detail: { without: 0, waiting: 4 } });
    expect(problems(calm).some((p) => p.code === 'power_shortage')).toBe(false);

    // A plant short of capacity: the buildings the rolling blackout leaves out, by its own count (a coal plant at 1 %
    // of its funding for 12 big factories of stage 3 on 4×4 lots — P5-02: SC4 lot capacities, AP-47).
    const busy = blankGame();
    roadColumn(busy, 10, HIGHWAY_ROW + 1, 31);
    const busyPlant = stampPlant(busy);
    busyPlant.funding = 1;
    for (let y = 5; y <= 25; y += 4) for (const x of [6, 11]) lot(busy, x, y, { kind: 'I', stage: 3, w: 4, h: 4 });
    wire(busy);
    const report = recomputeUtilities(busy);
    expect(report.power.demand).toBeGreaterThan(report.power.supply);
    const short = find(problems(busy), 'power_shortage');
    expect(short.detail).toMatchObject({
      without: report.power.consumers - report.power.served,
      waiting: 0,
      supply: producerSupply(busy, busyPlant, 'power'),
      demand: report.power.demand,
    });
    expect(short.amount).toBe(report.power.demand - report.power.supply);
    expect(short.count).toBe(lacking(busy, 'power').count);
  });

  it('density: buildings at the top stage of a low or medium lot while their zone has demand and their next stage has power and water', () => {
    const state = blankGame();
    roadColumn(state, 10, HIGHWAY_ROW + 1, 20);
    stampPlant(state);
    stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
    // The top stage of each density (P5-02: R low 1–3, medium up to 6).
    lot(state, 11, 8, { stage: maxStageOf('R', 'low') as BuildingStage, density: 'low' });
    lot(state, 11, 9, { stage: maxStageOf('R', 'medium') as BuildingStage, density: 'medium' });
    lot(state, 11, 10, { stage: 1, density: 'high' });
    lot(state, 20, 25, { stage: maxStageOf('R', 'low') as BuildingStage, density: 'low' }); // no road: "Buildings without a road" is its cause
    pinDemand(state, { R: 50 });
    wire(state);
    const list = problems(state);
    const p = find(list, 'density_limit');
    expect(p).toMatchObject({ count: 2, detail: { low: 1, medium: 1 }, actions: [{ kind: 'build', target: 'density' }] });
    expect(find(list, 'no_road_access').count).toBe(1);
    pinDemand(state, { R: -20 });
    expect(problems(state).some((x) => x.code === 'density_limit')).toBe(false);
  });

  it('a low-density town without water asks for water first: density would not help yet (P2-D51)', () => {
    // The UX review's town: low-density homes and industry. The summary said "Density holds growth back —
    // raise the density" and nothing about the resource, yet the next stage needs it as well (P5-02: R2 water from
    // stage 4, X38). Industry on low density is farms (P5-02): no stages, no water, never a density cause.
    const state = blankGame();
    roadColumn(state, 10, HIGHWAY_ROW + 1, 20);
    stampPlant(state);
    const top = maxStageOf('R', 'low') as BuildingStage;
    const homes: Building[] = [];
    for (let y = 6; y <= 15; y++) {
      homes.push(lot(state, 9, y, { stage: top, density: 'low' }));
      lot(state, 11, y, { kind: 'I', developer: 'IA', stage: 1, density: 'low' });
    }
    pinDemand(state, { R: 40, I: 30 });
    state.tick = 3 * 30; // young buildings count too: like the density, the cause does not wait for their age
    wire(state);
    let list = problems(state);
    expect(list.some((p) => p.code === 'density_limit')).toBe(false);
    expect(list.some((p) => p.code === 'power_shortage')).toBe(false);
    expect(find(list, 'water_shortage')).toMatchObject({
      severity: 'info',
      count: homes.length,
      affected: residents(homes),
      detail: { without: 0, waiting: 0, denser: homes.length, supply: 0 },
      actions: [{ kind: 'build', target: DEFAULT_WATER_KIND }],
    });

    // With a pump the density is what is left: now the summary says so.
    stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
    wire(state);
    list = problems(state);
    expect(list.some((p) => p.code === 'water_shortage')).toBe(false);
    expect(find(list, 'density_limit')).toMatchObject({ count: homes.length, detail: { low: homes.length, medium: 0 } });

    // The top of medium: the next stage needs high density. Its tile without power: it loses its stage ("without").
    lot(state, 13, 6, { stage: maxStageOf('R', 'medium') as BuildingStage, density: 'medium' });
    wire(state);
    list = problems(state);
    expect(find(list, 'density_limit')).toMatchObject({ count: homes.length + 1, detail: { low: homes.length, medium: 1 } });
    state.world.power[idx(state.world, 13, 6)] = 0;
    list = problems(state);
    expect(find(list, 'power_shortage')).toMatchObject({ severity: 'warning', count: 1, detail: { without: 1, denser: 0 } });
    expect(find(list, 'density_limit').count).toBe(homes.length);
  });

  it('money comes first; ranking by urgency, then people affected; nothing changes the state', () => {
    const { state } = troubleTown();
    state.economy.funds = -500;
    const before = hashState(state);
    const list = problems(state);
    expect(hashState(state)).toBe(before);
    expect(list[0]!.code).toBe('funds_negative');
    const districts = list.filter((p) => !p.cityWide);
    const tier = (p: CityProblem): number => (p.severity === 'critical' ? 0 : p.severity === 'warning' ? 1 : isServiceNote(p) ? 3 : 2);
    for (let k = 1; k < districts.length; k++) {
      const [a, b] = [districts[k - 1]!, districts[k]!];
      expect(tier(a)).toBeLessThanOrEqual(tier(b));
      if (tier(a) === tier(b)) expect(a.affected).toBeGreaterThanOrEqual(b.affected);
    }
  });

  it('below the penalty ramp the causes that hurt now lead and service gaps that cost nothing yet come last', () => {
    const { state } = troubleTown();
    state.stats.population = 900;
    const districts = problems(state).filter((p) => !p.cityWide);
    const notes = districts.filter(isServiceNote);
    expect(notes.length).toBeGreaterThan(0);
    const firstNote = districts.indexOf(notes[0]!);
    // Every service note sits after every other cause, however many people it concerns.
    expect(districts.slice(firstNote).every(isServiceNote)).toBe(true);
    expect(districts.slice(0, firstNote).some((p) => p.severity === 'warning')).toBe(true);
    expect(Math.max(...notes.map((p) => p.affected))).toBeGreaterThan(Math.min(...districts.slice(0, firstNote).map((p) => p.affected)));
  });

  it('below the penalty ramp (no services needed before 1 000 residents) service gaps are notes', () => {
    const { state } = crowdedTown();
    // P5-02: SC4 lot capacities (AP-47) — the town's 26 small houses no longer reach the ramp; past it, gaps warn.
    expect(state.stats.population).toBeLessThan(BALANCE.desirability.shortageRamp.from);
    state.stats.population = BALANCE.desirability.shortageRamp.to;
    expect(find(problems(state), 'service_missing', { service: 'fire' }).severity).toBe('warning');
    expect(find(problems(state), 'service_out_of_range', { service: 'health' }).severity).toBe('warning');
    state.stats.population = 900;
    const list = problems(state);
    expect(find(list, 'service_missing', { service: 'fire' }).severity).toBe('info');
    expect(find(list, 'service_out_of_range', { service: 'health' }).severity).toBe('info');
    expect(find(list, 'service_over_capacity', { service: 'health' }).severity).toBe('info');
    // A stopped facility is still a warning: it costs upkeep for nothing.
    expect(find(list, 'facility_not_working', { reason: 'unfunded' }).severity).toBe('warning');
  });

  it('a cause keeps its key across rankings: one entry per key, a first facility and a new landfill do not make it another cause', () => {
    const keys = (list: readonly CityProblem[]) => list.map(causeKey);
    const unique = (list: readonly CityProblem[]) => expect(new Set(keys(list)).size).toBe(list.length);
    const town = crowdedTown();
    const { state } = town;
    const missing = find(problems(state), 'service_missing', { service: 'fire' });
    unique(problems(state));
    // Code, service and reason tell causes apart.
    expect(causeKey(find(problems(state), 'service_over_capacity', { service: 'health' }))).not.toBe(
      causeKey(find(problems(state), 'service_out_of_range', { service: 'health' })),
    );
    expect(causeKey({ code: 'facility_not_working', service: null, reason: 'no_road' })).not.toBe(
      causeKey({ code: 'facility_not_working', service: null, reason: 'unfunded' }),
    );
    expect(causeKey({ code: 'facility_not_working', service: null, reason: 'no_power' })).not.toBe(
      causeKey({ code: 'utility_not_working', service: null, reason: 'no_power' }),
    );
    expect(causeKey({ code: 'service_missing', service: 'fire', reason: null })).not.toBe(causeKey({ code: 'service_missing', service: 'police', reason: null }));

    // The first fire station, still being built in the north-east corner: the houses it will reach drop
    // out of the cause, the rest are now out of its reach — the same cause, fewer people.
    civic(state, 'fire_station', 31, 0).state = 'construction';
    let list = problems(state);
    unique(list);
    const range = find(list, 'service_out_of_range', { service: 'fire' });
    expect(list.some((p) => p.code === 'service_missing')).toBe(false);
    expect(causeKey(range)).toBe(causeKey(missing));
    expect(range.affected).toBeGreaterThan(0);
    expect(range.affected).toBeLessThan(missing.affected);

    // Street waste: full landfills, then a new landfill tile turns it into short collection — one cause.
    const full = find(list, 'waste_landfill_full');
    setZone(state.world, 22 * state.world.width + 9, ZoneType.Landfill);
    list = problems(state);
    unique(list);
    const short = find(list, 'waste_capacity');
    expect(causeKey(short)).toBe(causeKey(full));
    applyDepartmentFunding(state, 'waste', 0);
    expect(causeKey(find(problems(state), 'waste_unfunded'))).toBe(causeKey(full));
    // Below the penalty ramp, and with money trouble on top: still one entry per key.
    state.stats.population = 900;
    state.economy.funds = -1;
    unique(problems(state));
  });

  it('an empty city has no problem, and a service nobody needs is not a problem either', () => {
    const state = blankGame();
    expect(problems(state)).toEqual([]);
    stampPlant(state);
    stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
    civic(state, 'police_station', 2, HIGHWAY_ROW + 1);
    wire(state);
    expect(problems(state)).toEqual([]);
  });
});

describe('police in the city summary (P3-05: a field, no places)', () => {
  /** Houses by the highway, power and water; no police yet. */
  function homes(): { state: GameState; near: Building; far: Building } {
    const state = blankGame();
    stampPlant(state);
    stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
    const near = lot(state, 4, HIGHWAY_ROW + 1, { stage: 3 });
    const far = lot(state, 29, HIGHWAY_ROW + 1, { stage: 3 });
    wire(state);
    state.stats.population = 5000;
    return { state, near, far };
  }

  it('no police building: every home and workplace with a road is "none yet"; one the field does not reach is "out of reach"', () => {
    const { state, near, far } = homes();
    expect(find(problems(state), 'service_missing', { service: 'police' })).toMatchObject({
      count: 2,
      affected: people(near) + people(far),
      amount: people(near) + people(far),
      actions: [{ kind: 'build', target: 'police_station' }],
      severity: 'warning',
    });
    // A kiosk (radius 12) by the near house: the far one, 25 tiles away, stays without police.
    stampPlaceable(state, 'police_post', 2, HIGHWAY_ROW + 1);
    const list = problems(state);
    expect(list.some((p) => p.code === 'service_missing' && p.service === 'police')).toBe(false);
    expect(find(list, 'service_out_of_range', { service: 'police' })).toMatchObject({ count: 1, affected: people(far), exampleTile: idx(state.world, far.x, far.y) });
    expect(list.some((p) => p.code === 'service_over_capacity' && p.service === 'police')).toBe(false);
    // A kiosk being built by the far house: it will reach it, so the house is not counted (as consumers of
    // a site are not); unfunded, it is a stopped facility that leaves the house without police.
    const site = stampPlaceable(state, 'police_post', 30, HIGHWAY_ROW + 2, { state: 'construction', readyAt: 45 });
    expect(problems(state).filter((p) => p.service === 'police' || p.code === 'facility_not_working')).toEqual([]);
    site.state = 'active';
    site.funding = 0;
    expect(find(problems(state), 'facility_not_working', { reason: 'unfunded' })).toMatchObject({ count: 1, affected: people(far) });
    site.funding = 100;
    // A kiosk without a road, power or water still works: no stopped facility, and with one by the far
    // house nobody is without police.
    stampPlaceable(state, 'police_post', 29, 20);
    stampPlaceable(state, 'police_post', 28, HIGHWAY_ROW + 1);
    expect(problems(state).filter((p) => p.service === 'police' || p.code === 'facility_not_working')).toEqual([]);
  });
});

describe('the causes of P3-14: strikes, hotspots without fire cover, blackouts, loans', () => {
  /** Houses by the highway with power and water (as `police in the city summary`). */
  function town(): { state: GameState; near: Building; far: Building } {
    const state = blankGame();
    stampPlant(state);
    stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
    const near = lot(state, 4, HIGHWAY_ROW + 1, { stage: 3 });
    const far = lot(state, 29, HIGHWAY_ROW + 1, { stage: 3 });
    wire(state);
    state.stats.population = 5000;
    return { state, near, far };
  }

  it('a striking department is one entry: its buildings, the people it serves, the funding tab as the fix', () => {
    const { state, near, far } = town();
    const post = stampPlaceable(state, 'police_post', 2, HIGHWAY_ROW + 1);
    expect(problems(state).some((p) => p.code === 'department_strike')).toBe(false);
    state.economy.strikes.police = { untilTick: state.tick + 1 + 5 * BALANCE.time.daysPerMonth };
    const list = problems(state);
    const strike = find(list, 'department_strike', { service: 'police' });
    // The kiosk without the strike reaches the near house only: that is who loses police strength.
    expect(strike).toMatchObject({
      severity: 'warning',
      count: 1,
      affected: people(near),
      exampleTile: idx(state.world, post.x, post.y),
      actions: [{ kind: 'funding', department: 'police' }],
      detail: { months: 5, funding: 100 },
    });
    expect(people(far)).toBeGreaterThan(0);
    // The far house out of reach: while the police strike, their funding comes first (it shrinks every radius).
    expect(find(list, 'service_out_of_range', { service: 'police' })).toMatchObject({
      count: 1,
      actions: [{ kind: 'funding', department: 'police' }, { kind: 'build', target: 'police_station' }],
      detail: { homes: 1, residents: people(far), funding: 100, strike: 1 },
    });
    // Ranked with the other warnings by people, one entry per department (its own key).
    expect(list.filter((p) => causeKey(p) === causeKey(strike))).toHaveLength(1);
    const warnings = list.filter((p) => p.severity === 'warning' && !p.cityWide);
    for (let k = 1; k < warnings.length; k++) expect(warnings[k - 1]!.affected).toBeGreaterThanOrEqual(warnings[k]!.affected);

    // No strike, funding below 100 %: building one closer first, the funding after.
    state.economy.strikes.police = null;
    post.funding = 60;
    expect(find(problems(state), 'service_out_of_range', { service: 'police' }).actions).toEqual([
      { kind: 'build', target: 'police_station' },
      { kind: 'funding', department: 'police' },
    ]);
    post.funding = 100;
    expect(find(problems(state), 'service_out_of_range', { service: 'police' }).actions).toEqual([{ kind: 'build', target: 'police_station' }]);
    state.economy.strikes.police = { untilTick: state.tick + 1 + 5 * BALANCE.time.daysPerMonth };
    // Schools strike over places: build more of them or fund their staff; the grade is in the detail.
    stampPlaceable(state, 'primary_school', 6, HIGHWAY_ROW + 3);
    state.economy.strikes.education = { untilTick: state.tick + 1 + 18 * BALANCE.time.daysPerMonth };
    const school = find(problems(state), 'department_strike', { service: 'education' });
    expect(school.actions).toEqual([
      { kind: 'build', target: 'primary_school' },
      { kind: 'funding', department: 'education' },
    ]);
    expect(school.detail.months).toBe(18);
    expect(school.detail.grade).toBeGreaterThanOrEqual(0);
    expect(causeKey(school)).not.toBe(causeKey(strike));
    // A department with no finished building has nothing to strike with.
    state.buildings.splice(state.buildings.indexOf(post), 1);
    state.buildingIndex.delete(post.id);
    expect(problems(state).some((p) => p.code === 'department_strike' && p.service === 'police')).toBe(false);
  });

  it('a hotspot without fire cover names its buildings; a station in reach, a site or fires off end it', () => {
    const { state, near, far } = town();
    const ctx = diagnosticsContext(state);
    // A hotspot around the near house (the fire hazard of the moment, with one made-up hotspot).
    const hot = { tile: idx(state.world, near.x, near.y), x: near.x, y: near.y, tiles: 60, chance: 0.12 };
    const withHotspot = { ...ctx, hazard: { ...ctx.hazard, hotspots: [hot] } };
    const list = cityProblems(state, withHotspot);
    const entry = find(list, 'fire_hotspot');
    expect(entry).toMatchObject({
      severity: 'warning',
      service: null,
      count: 1,
      affected: people(near),
      amount: 1,
      exampleTile: idx(state.world, near.x, near.y),
      actions: [{ kind: 'build', target: 'fire_station' }],
      detail: { hotspots: 1, chance: 12, tiles: 60 },
    });
    expect(people(far)).toBeGreaterThan(0);
    // Its own cause next to fire protection out of reach (same fix, another key).
    expect(causeKey(entry)).not.toBe(causeKey(find(list, 'service_missing', { service: 'fire' })));
    // Fires off: nothing can burn.
    state.options.localFires = false;
    expect(cityProblems(state, withHotspot).some((p) => p.code === 'fire_hotspot')).toBe(false);
    state.options.localFires = true;
    // A fire station being built by it will cover it: left out, as service gaps leave out sites.
    const site = stampPlaceable(state, 'fire_station', 6, HIGHWAY_ROW + 3, { state: 'construction', readyAt: 45 });
    expect(cityProblems(state, withHotspot).some((p) => p.code === 'fire_hotspot')).toBe(false);
    // Built, it reaches the house: covered.
    site.state = 'active';
    const covered = diagnosticsContext(state);
    expect(footprintStrength(covered.fire, near)).toBeGreaterThan(0);
    expect(cityProblems(state, { ...covered, hazard: { ...covered.hazard, hotspots: [hot] } }).some((p) => p.code === 'fire_hotspot')).toBe(false);
  });

  it('working plants short of the demand: the power entry is a rolling blackout', () => {
    const state = blankGame();
    roadColumn(state, 10, HIGHWAY_ROW + 1, 20);
    const plant = stampPlant(state);
    // Stage-3 factories on 4×4 lots (P5-02: SC4 lot capacities, AP-47 — a 1×1 one draws a single MWh).
    for (let y = HIGHWAY_ROW + 1; y <= 17; y += 4) for (const x of [6, 11]) lot(state, x, y, { stage: 3, kind: 'I', w: 4, h: 4 });
    wire(state);
    expect(state.stats.powerSupply).toBeGreaterThanOrEqual(state.stats.powerDemand);
    expect(problems(state).find((p) => p.code === 'power_shortage')?.detail.blackout ?? 0).toBe(0);
    plant.funding = 1;
    wire(state);
    expect(state.stats.powerSupply).toBeGreaterThan(0);
    expect(state.stats.powerSupply).toBeLessThan(state.stats.powerDemand);
    expect(find(problems(state), 'power_shortage')).toMatchObject({ severity: 'warning', detail: { blackout: 1 }, actions: [{ kind: 'build', target: DEFAULT_POWER_KIND }] });
  });

  it('a forecast below zero because of the loans is "loan unaffordable" — one cause with the deficit', () => {
    const state = blankGame();
    stampPlant(state);
    expect(run(state, { type: 'takeLoan', amount: 200_000 }).result.ok).toBe(true);
    // Funds just enough for the rest of the year without the loan payments: the payments take them below zero.
    const f = forecast(state);
    let net = 0;
    let worst = 0;
    for (const m of f.months) {
      net += m.taxes + m.gambling - (m.operatingExpenses - m.interest);
      worst = Math.min(worst, net);
    }
    state.economy.funds = -worst + 10;
    const loan = find(problems(state), 'loan_unaffordable');
    expect(loan).toMatchObject({ cityWide: true, severity: 'warning', actions: [{ kind: 'budget', tab: 'loan' }, { kind: 'budget', tab: 'forecast' }] });
    expect(loan.detail.loans).toBe(1);
    expect(loan.detail.payment).toBeGreaterThan(0);
    expect(problems(state).some((p) => p.code === 'forecast_deficit')).toBe(false);
    // Short even without the payments: the deficit itself, the same cause (key) as before.
    state.economy.funds = -worst - f.months.reduce((s, m) => s + m.interest + m.principal, 0) - 10_000;
    if (state.economy.funds < 0) state.economy.funds = 1;
    const deficit = find(problems(state), 'forecast_deficit');
    expect(causeKey(deficit)).toBe(causeKey(loan));
    expect(problems(state).some((p) => p.code === 'loan_unaffordable')).toBe(false);
    // City-wide entries first.
    expect(problems(state)[0]!.code).toBe('forecast_deficit');
  });
});
