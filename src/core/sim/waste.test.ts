import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { massReportIssue, type WasteMassReport } from '../contracts.ts';
import { hashState } from '../hash.ts';
import type { Command } from '../rules/commands.ts';
import { blankGame, HIGHWAY_ROW, newContext, run, stampBuilding, stampPlant } from '../rules/test-helpers.ts';
import { validateCommand } from '../rules/validate.ts';
import type { GameState } from '../state.ts';
import type { CivicKind } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { MAX_STORED_MASS, streetWasteAt, totalStoredMass } from '../world/waste-store.ts';
import { idx } from '../world/world.ts';
import { operatingExpenses } from './finance.ts';
import { clearBuilding, rebuildBuilding } from './growth-actions.ts';
import { completeConstructions } from './growth.ts';
import type { ZoneBuilding } from './growth-rules.ts';
import { growthLot } from './lots.ts';
import { capacityOf } from './stages.ts';
import { stepTick, SYSTEMS, type SimSystem } from './tick.ts';
import { recomputeUtilities, utilitiesSystem } from './utilities.ts';
import {
  burnerOutput,
  cityGenerationMilli,
  cityResidents,
  collectionFee,
  decomposeLandfills,
  generationFactors,
  generationMilliOf,
  landfillDecay,
  landfillIntakes,
  mergedWaste,
  plannedCollection,
  planWasteMonth,
  recyclingEffect,
  recyclingShare,
  streetWaste,
  wasteCapacities,
  wasteMonthly,
  wasteSystem,
} from './waste.ts';

const S = BALANCE.sanitation;
const L = S.landfill;
const ROW = HIGHWAY_ROW + 1;
/** Top row of the 2-high landfill strips: rows 6 and 7, both within the highway's access radius. */
const LANDFILL_ROW = HIGHWAY_ROW + 2;
/** A big I: stage 3 on the largest I lot, 4×6 (P5-02, AP-46), 120 jobs (AP-47). */
const BIG_I = { kind: 'I', stage: 3, w: 4, h: 6 } as const;
/** A big I (120 jobs · 120 milli) makes 14.4 units a month. */
const BIG_I_MILLI = capacityOf(BIG_I) * S.generationMilli.I;
/** A stage-1 house on one tile: 6 residents (AP-47) · 40 milli. */
const HOUSE_MILLI = capacityOf({ kind: 'R', stage: 1, w: 1, h: 1 }) * S.generationMilli.R;
/** A residential tower: stage 8 on a 2×2 (stamped), 1 000 residents (AP-47). */
const TOWER = { kind: 'R', stage: 8, w: 2, h: 2 } as const;

/** 32×32 with a power plant (tiles 26..29, 0..3) and a water pump on the highway at the right edge. */
function poweredTown(): GameState {
  const state = blankGame({ funds: 1_000_000 });
  stampPlant(state);
  stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
  recomputeUtilities(state);
  return state;
}

/** Left edge of the waste plants north of the highway, west of the power plant (recycling 3×2, waste-to-energy 4×4). */
const RECYCLING_X = 22;
const BURNER_X = 18;

/** A finished waste plant on the highway's north side, right above it, next to the producers. */
function plant(state: GameState, kind: CivicKind, x: number, extra: Partial<Building> = {}): Building {
  const { w, h } = placeableSpec(kind);
  const b = stampBuilding(state, { kind, x, y: HIGHWAY_ROW - h, w, h, ...extra });
  recomputeUtilities(state);
  return b;
}

/** A big I with its top-left at (x, y): tiles x..x+3, y..y+5. */
function bigI(state: GameState, x: number, y = ROW): Building {
  return stampBuilding(state, { ...BIG_I, x, y });
}

/** Zones a landfill `w` tiles wide and `h` high (blocks of at least 2×2). */
function zoneLandfill(state: GameState, x: number, y: number, w: number, h = 2): void {
  const { result } = run(state, { type: 'zoneLandfill', rect: { x, y, w, h } });
  expect(result.ok).toBe(true);
  expect(result.issues.map((i) => i.code)).not.toContain('landfill_block');
}

/** One month close of the waste step; the report always passes its invariant (the mass balance). */
function month(state: GameState, population?: number): WasteMassReport {
  const report = wasteMonthly(state, newContext(), population);
  expect(massReportIssue(report)).toBeNull();
  expect(report.storedEnd).toBe(report.storedStart + report.generated - report.burned - report.decomposed);
  expect(report.storedEnd).toBe(totalStoredMass(state.buildings, state.waste));
  return report;
}

function stored(state: GameState): number {
  return totalStoredMass(state.buildings, state.waste);
}

/** Exactly 10 000 residents out of road reach (they draw no power): 10 towers of 1 000. */
function tenThousand(state: GameState): void {
  expect(capacityOf(TOWER)).toBe(1000);
  for (let k = 0; k < 10; k++) stampBuilding(state, { ...TOWER, x: (k % 5) * 2, y: 10 + Math.floor(k / 5) * 2 });
  expect(cityResidents(state)).toBe(10_000);
}

describe('generation (GAME_DESIGN §13, AP-07)', () => {
  it('milli-units per resident or job of active R/C/I only, times the factor', () => {
    const at = (kind: 'R' | 'C' | 'I', level: number, big = false, state: Building['state'] = 'active') =>
      ({ kind, stage: level, w: big ? BIG_I.w : 1, h: big ? BIG_I.h : 1, state }) as Building;
    // Residents and jobs of the stage on its lot (AP-47): a house 6, a stage-2 shop 4, a big I 120.
    expect(generationMilliOf(at('R', 1))).toBe(6 * 40);
    expect(generationMilliOf(at('C', 2))).toBe(4 * 60);
    expect(generationMilliOf(at('I', 3, true))).toBe(BIG_I_MILLI);
    expect(BIG_I_MILLI).toBe(14_400);
    expect(generationMilliOf(at('I', 3, true), 0.8)).toBe(11_520);
    expect(generationMilliOf(at('R', 1), 0.9)).toBe(216);
    expect(generationMilliOf(at('R', 3, false, 'construction'))).toBe(0);
    expect(generationMilliOf(at('R', 3, false, 'abandoned'))).toBe(0);
    expect(generationMilliOf({ kind: 'primary_school', stage: 1, w: 2, h: 2, state: 'active' })).toBe(0);
  });

  it('small sources keep a fixed-point remainder: a stage-1 house makes a unit every few months', () => {
    const state = blankGame();
    const house = stampBuilding(state, { x: 10, y: ROW });
    const units: number[] = [];
    for (let m = 0; m < 25; m++) units.push(month(state).generated);
    // 240 milli a month: 0, 0, 0, 0 (960), 1 (1200 → 200), ... — 25 · 240 = 6 000 = 6 whole units exactly.
    expect(HOUSE_MILLI).toBe(240);
    expect(units.slice(0, 5)).toEqual([0, 0, 0, 0, 1]);
    expect(house.waste).toBe(6);
    expect(house.wasteRemainder).toBe(0);
    for (let m = 0; m < 1200; m++) month(state);
    expect(house.waste).toBe(6 + 288); // 100 years: nothing lost to rounding
  });

  it('masses never wrap', () => {
    const state = blankGame();
    const b = bigI(state, 4);
    expect(month(state).generated).toBe(14); // 14 400 milli
    b.waste = MAX_STORED_MASS;
    expect(() => wasteMonthly(state)).toThrow(RangeError);
  });

  it('the garbage ordinances lower what every building makes (Paper Reduction ×0.90, Tire Recycling ×0.97)', () => {
    const state = blankGame();
    bigI(state, 4);
    expect(generationFactors(state)).toMatchObject({ ordinances: 1, factor: 1 });
    state.economy.ordinances = ['paper_reduction', 'tire_recycling'];
    const f = generationFactors(state);
    expect(f.ordinances).toBeCloseTo(0.9 * 0.97, 12);
    expect(cityGenerationMilli(state)).toBe(Math.round(BIG_I_MILLI * 0.9 * 0.97));
    // Ordinances are not recycling: nothing is reported as recycled.
    expect(month(state)).toMatchObject({ generated: 12, recycled: 0 });
  });
});

describe('recycling (GAME_DESIGN §13, BALANCE §16 P, X32)', () => {
  it('20 % of the city while every centre has at most 25 000 residents, less in proportion above, never more than 20 %', () => {
    expect(recyclingShare(0, 10_000)).toBe(0);
    expect(recyclingShare(25_000, 0)).toBe(0.2);
    expect(recyclingShare(25_000, 10_000)).toBe(0.2);
    expect(recyclingShare(25_000, 25_000)).toBe(0.2);
    expect(recyclingShare(25_000, 50_000)).toBeCloseTo(0.1, 12);
    expect(recyclingShare(25_000, 100_000)).toBeCloseTo(0.05, 12);
    expect(recyclingShare(50_000, 50_000)).toBe(0.2);
    expect(recyclingShare(75_000, 10_000)).toBe(0.2);
  });

  it('at 10 000 residents one centre takes 20 % off generation; at 50 000 only 10 %; two centres 20 % again', () => {
    const state = poweredTown();
    tenThousand(state);
    const before = cityGenerationMilli(state);
    expect(before).toBe(10 * 1000 * S.generationMilli.R);
    const centre = plant(state, 'recycling_center', RECYCLING_X);
    expect(recyclingEffect(state)).toEqual({ centres: 1, served: 25_000, population: 10_000, share: 0.2 });
    expect(cityGenerationMilli(state)).toBe(before * 0.8);
    // The same city counted as 50 000 residents: one centre serves half of them.
    expect(generationFactors(state, 50_000).recycling.share).toBeCloseTo(0.1, 12);
    expect(cityGenerationMilli(state, generationFactors(state, 50_000).factor)).toBe(Math.round(before * 0.9));
    plant(state, 'recycling_center', RECYCLING_X - 3);
    expect(generationFactors(state, 50_000).recycling.share).toBe(0.2);
    expect(centre.state).toBe('active');
  });

  it('it lowers generation, it moves no mass: old backlog stays, the prevented units are a line of their own', () => {
    const state = poweredTown();
    plant(state, 'recycling_center', RECYCLING_X);
    const sources = [0, 4, 8, 12, 16].map((x) => bigI(state, x));
    sources[0]!.waste = 1000;
    const r = month(state);
    // 5 × 14 400 × 0.8 = 57 600 milli: 11 units each, 520 milli carried; 5 × 2 880 milli = 14 units not made.
    expect(r).toMatchObject({ generated: 55, recycled: 14, burned: 0, storedStart: 1000, storedEnd: 1055 });
    expect(sources.map((b) => b.waste)).toEqual([1011, 11, 11, 11, 11]);
    expect(sources[1]!.wasteRemainder).toBe(520);
  });

  it('waste funding scales the residents a centre serves; without power or funding it does nothing', () => {
    const state = poweredTown();
    plant(state, 'recycling_center', RECYCLING_X);
    expect(recyclingEffect(state, 50_000)).toMatchObject({ served: 25_000, share: 0.1 });
    run(state, { type: 'setFunding', department: 'waste', level: 50 });
    expect(recyclingEffect(state, 50_000)).toMatchObject({ served: 12_500 });
    expect(recyclingEffect(state, 50_000).share).toBeCloseTo(0.05, 12);
    expect(recyclingEffect(state, 10_000).share).toBe(0.2);
    run(state, { type: 'setFunding', department: 'waste', level: 0 });
    expect(recyclingEffect(state, 10_000)).toMatchObject({ centres: 0, served: 0, share: 0 });
    run(state, { type: 'setFunding', department: 'waste', level: 100 });
    // It stops without power (BALANCE §14 P: waste buildings other than the landfill need it).
    run(state, { type: 'bulldoze', rect: { x: 26, y: 0, w: 4, h: 4 } });
    recomputeUtilities(state);
    expect(recyclingEffect(state, 10_000).share).toBe(0);
  });
});

describe('the waste-to-energy plant (GAME_DESIGN §13, AP-16)', () => {
  it('burns old backlog first, up to 500 × funding; next month it gives 10 MWh a unit, without waste nothing', () => {
    const state = poweredTown();
    const supply = state.stats.powerSupply;
    const wte = plant(state, 'waste_to_energy', BURNER_X);
    expect(wte.output).toBe(0);
    expect(state.stats.powerSupply).toBe(supply); // nothing burnt yet: no power
    const a = bigI(state, 0);
    const b = bigI(state, 4);
    a.waste = 300;
    b.waste = 400;
    const r = month(state);
    // Old first in id order: a 300, b 200 of its 400 old; the new 28 stay.
    expect(r).toMatchObject({ burned: 500, incinerationCapacity: 500, generated: 28, collected: 500 });
    expect([a.waste, b.waste]).toEqual([14, 214]);
    expect(wte.output).toBe(5000);
    expect(state.stats.powerSupply).toBe(supply + 5000);

    // Funding 50 %: it burns up to 250 and gives half the power.
    run(state, { type: 'setFunding', department: 'waste', level: 50 });
    expect(month(state)).toMatchObject({ burned: 250, incinerationCapacity: 250 });
    expect(wte.output).toBe(2500);
    // 120 %: it burns more, but gives no more than its output.
    run(state, { type: 'setFunding', department: 'waste', level: 120 });
    a.waste = 1000;
    expect(month(state)).toMatchObject({ burned: 600, incinerationCapacity: 600 });
    expect(wte.output).toBe(5000);

    // No waste left: no power the next month.
    run(state, { type: 'setFunding', department: 'waste', level: 100 });
    for (const x of state.buildings) if (x.kind === 'I') x.state = 'abandoned';
    while (month(state).burned > 0) {
      /* burn the rest */
    }
    expect(wte.output).toBe(0);
    expect(state.stats.powerSupply).toBe(supply);
  });

  it('burnerOutput: 5 000 MWh at 500 burnt, 0 at 0, never above its output', () => {
    expect(burnerOutput('waste_to_energy', 0)).toBe(0);
    expect(burnerOutput('waste_to_energy', 250)).toBe(2500);
    expect(burnerOutput('waste_to_energy', 500)).toBe(5000);
    expect(burnerOutput('waste_to_energy', 600)).toBe(5000);
  });

  it('a power plant itself: it needs a road, not power; without a road it burns nothing', () => {
    const state = poweredTown();
    const wte = plant(state, 'waste_to_energy', BURNER_X);
    bigI(state, 0).waste = 100;
    // The coal plant gone, the burner still works and feeds the network with what it burnt.
    run(state, { type: 'bulldoze', rect: { x: 26, y: 0, w: 4, h: 4 } });
    expect(month(state)).toMatchObject({ burned: 114 });
    expect(wte.output).toBe(1140);
    expect(state.stats.powerSupply).toBe(1140);
    // A burner far from any road burns nothing.
    const far = blankGame({ funds: 1_000_000 });
    const lonely = stampBuilding(far, { kind: 'waste_to_energy', x: 10, y: 20, w: 4, h: 4 });
    bigI(far, 0).waste = 100;
    expect(month(far)).toMatchObject({ burned: 0, incinerationCapacity: 0 });
    expect(lonely.output).toBe(0);
  });
});

describe('landfills (GAME_DESIGN §13, BALANCE §16 P)', () => {
  it('a tile decomposes 7 % of its contents, at most 15 a month: a full 300 loses 15, 100 loses 7', () => {
    expect(landfillDecay(300, 0)).toEqual({ units: 15, remainder: 0 });
    expect(landfillDecay(100, 0)).toEqual({ units: 7, remainder: 0 });
    expect(landfillDecay(215, 0)).toEqual({ units: 15, remainder: 50 }); // 15 050 milli: just at the ceiling
    expect(landfillDecay(50, 0)).toEqual({ units: 3, remainder: 500 });
    expect(landfillDecay(50, 500)).toEqual({ units: 4, remainder: 0 });
    expect(landfillDecay(1, 930)).toEqual({ units: 1, remainder: 0 });
    expect(landfillDecay(0, 0)).toEqual({ units: 0, remainder: 0 });
  });

  it('decompose first, then take the rest tile by tile up to free room and intake × funding', () => {
    const state = blankGame({ funds: 1_000_000 });
    zoneLandfill(state, 10, LANDFILL_ROW, 2);
    const first = idx(state.world, 10, LANDFILL_ROW);
    state.waste.landfill = [{ tile: first, stored: 280, remainder: 0 }];
    const b = bigI(state, 0);
    b.waste = 200;
    const r = month(state);
    // 7 % of 280 = 19.6 → 15 before the intake; then 35 into the first tile (its room), 50 into each other.
    expect(r.decomposed).toBe(15);
    expect(r.intakeCapacity).toBe(35 + 3 * L.intakePerTile);
    expect(r.landfilled).toBe(185);
    expect(r.collected).toBe(185);
    const second = idx(state.world, 10, LANDFILL_ROW + 1);
    expect(state.waste.landfill.map((c) => [c.tile, c.stored])).toEqual([
      [first, 300],
      [first + 1, 50],
      [second, 50],
      [second + 1, 50],
    ]);
    expect(b.waste).toBe(200 + 14 - 185);
    expect(r.landfillFree).toBe(4 * L.capacityPerTile - 450);

    run(state, { type: 'setFunding', department: 'waste', level: 50 });
    // Half the intake: 25 a tile; the full tile gets back the 15 it lost, 25 into the next, 29 old + 14 new left.
    expect(month(state)).toMatchObject({ landfilled: 43, street: 0 });
  });

  it('a full landfill takes back what decomposed; with no room left the waste stays on the street', () => {
    const state = blankGame({ funds: 1_000_000 });
    zoneLandfill(state, 10, LANDFILL_ROW, 2);
    const tiles = [0, 1].flatMap((dy) => [0, 1].map((dx) => idx(state.world, 10 + dx, LANDFILL_ROW + dy))).sort((a, b) => a - b);
    state.waste.landfill = tiles.map((tile) => ({ tile, stored: L.capacityPerTile, remainder: 0 }));
    const b = bigI(state, 0);
    b.waste = 1000;
    const r = month(state);
    expect(r).toMatchObject({ decomposed: 60, landfilled: 60, landfillFree: 0 });
    expect(state.waste.landfill.every((c) => c.stored === L.capacityPerTile)).toBe(true);
    expect(r.unprocessed).toBe(1000 + 14 - 60);
  });

  it('without funding or road access it takes nothing and decomposes by the same rule (no floor, P2-D41 gone)', () => {
    const state = blankGame({ funds: 1_000_000 });
    zoneLandfill(state, 10, LANDFILL_ROW, 2);
    zoneLandfill(state, 10, 20, 2); // far from any road
    const near = idx(state.world, 10, LANDFILL_ROW);
    const far = idx(state.world, 10, 20);
    state.waste.landfill = [
      { tile: near, stored: 200, remainder: 0 },
      { tile: far, stored: 100, remainder: 0 },
    ];
    expect(landfillIntakes(state).map((t) => t.limit)).toEqual([50, 50, 50, 50, 0, 0, 0, 0]);
    run(state, { type: 'setFunding', department: 'waste', level: 0 });
    bigI(state, 0).waste = 100;
    const r = month(state);
    expect(r).toMatchObject({ intakeCapacity: 0, landfilled: 0, decomposed: 14 + 7 });
  });

  it('decomposition keeps its remainder and empties a full tile in about ten years, at most 15 a month', () => {
    const state = blankGame({ funds: 1_000_000 });
    zoneLandfill(state, 10, LANDFILL_ROW, 2);
    const tile = idx(state.world, 10, LANDFILL_ROW);
    state.waste.landfill = [{ tile, stored: L.capacityPerTile, remainder: 0 }];
    const lost: number[] = [];
    while (state.waste.landfill.length > 0) lost.push(decomposeLandfills(state));
    expect(lost.slice(0, 6)).toEqual([15, 15, 15, 15, 15, 15]);
    expect(lost.reduce((a, b) => a + b, 0)).toBe(L.capacityPerTile);
    expect(Math.max(...lost)).toBe(L.decayMaxPerTile);
    expect(lost.length).toBeGreaterThan(72);
    expect(lost.length).toBeLessThan(150);
  });

  it('a working landfill fills by its intake less what it loses: 50 a month into an empty tile', () => {
    const state = blankGame({ funds: 1_000_000 });
    zoneLandfill(state, 10, LANDFILL_ROW, 2);
    const tile = idx(state.world, 10, LANDFILL_ROW);
    const b = bigI(state, 0);
    const fill: number[] = [];
    for (let m = 0; m < 8; m++) {
      b.waste = 1000;
      month(state);
      fill.push(state.waste.landfill.find((c) => c.tile === tile)?.stored ?? 0);
    }
    // 50, then +50 less 7 % of the contents (3, 7, 10, 12 with the remainders, then the ceiling 15) until full.
    expect(fill).toEqual([50, 97, 140, 180, 218, 253, 288, 300]);
  });
});

describe('the collection fee (BALANCE §16 P)', () => {
  it('0.005 a collected unit joins the waste line exactly; the line is rounded once a month', () => {
    expect(collectionFee(0)).toBe(0);
    expect(collectionFee(500)).toBe(2.5);
    const state = blankGame({ funds: 1_000_000 });
    zoneLandfill(state, 10, LANDFILL_ROW, 2); // 4 tiles: 40 a month
    expect(operatingExpenses(state, 0, { collected: 0 }).waste).toBe(40);
    expect(operatingExpenses(state, 0, { collected: 99 }).waste).toBe(40); // 40.495
    expect(operatingExpenses(state, 0, { collected: 100 }).waste).toBe(41); // 40.5: half up
    expect(operatingExpenses(state, 0, { collected: 300 }).waste).toBe(42); // 41.5
    // Outside a close the fee is what the coming close would collect now.
    bigI(state, 0).waste = 186;
    expect(plannedCollection(state)).toBe(200);
    expect(operatingExpenses(state).waste).toBe(41);
    expect(planWasteMonth(state).landfilled).toBe(200);
  });

  it('the month close charges what its waste step collected', () => {
    const state = poweredTown();
    zoneLandfill(state, 10, LANDFILL_ROW, 2);
    const b = bigI(state, 0);
    const days = BALANCE.time.daysPerMonth;
    b.waste = 186;
    let report: WasteMassReport | null = null;
    let expense = -1;
    for (let d = 0; d < days; d++) {
      for (const e of stepTick(state, [], SYSTEMS).events) {
        if (e.kind === 'wasteReport') report = e.report;
        if (e.kind === 'monthlyBudget') expense = e.report.expenses.waste;
      }
    }
    expect(report).not.toBeNull();
    expect(report!.collected).toBe(200);
    expect(expense).toBe(Math.round(40 + 200 * S.collectionFee));
  });
});

describe('overload and recovery (GAME_DESIGN §5.2, A13–A14)', () => {
  /**
   * A street off the highway: a road from (16, 5) down to (16, 20), four big I along it on both sides (x 12..15 and
   * 17..20, rows 9..20, out of the highway's reach) making 57.6 units a month, and a 2-high landfill strip `w` wide
   * under the highway.
   */
  function district(w: number): { state: GameState; sources: Building[] } {
    const state = blankGame({ funds: 1_000_000 });
    const path = [];
    for (let y = HIGHWAY_ROW + 1; y <= 20; y++) path.push({ x: 16, y });
    expect(run(state, { type: 'buildRoad', path }).result.ok).toBe(true);
    const sources = [[12, 9], [17, 9], [12, 15], [17, 15]].map(([x, y]) => bigI(state, x!, y!));
    zoneLandfill(state, 0, LANDFILL_ROW, w);
    return { state, sources };
  }

  it('over capacity the backlog grows; more intake brings it down, old waste first', () => {
    const { state } = district(2);
    run(state, { type: 'setFunding', department: 'waste', level: 20 }); // 4 tiles × 10 = 40 < 57.6
    const backlog: number[] = [];
    for (let m = 0; m < 6; m++) {
      const r = month(state);
      expect(r.landfilled).toBe(40);
      expect(r.unprocessed).toBeGreaterThan(0);
      backlog.push(r.street);
    }
    expect(backlog).toEqual([...backlog].sort((a, b) => a - b));
    expect(backlog.at(-1)).toBeGreaterThan(backlog[0]!);

    run(state, { type: 'setFunding', department: 'waste', level: 100 }); // 200 a month against 57.6
    const after: number[] = [];
    for (let m = 0; m < 6; m++) after.push(month(state).street);
    expect(after[0]).toBeLessThan(backlog.at(-1)!);
    expect(after.at(-1)).toBe(0);
  });

  it('a broken road leaves the waste on the street; the repair collects the old backlog', () => {
    const { state, sources } = district(4);
    expect(month(state).street).toBe(0);
    run(state, { type: 'bulldoze', rect: { x: 16, y: 7, w: 1, h: 1 } });
    for (let m = 0; m < 3; m++) {
      const r = month(state);
      expect(r.unreachable).toBe(r.street);
      expect(r.landfilled).toBe(0);
    }
    const piled = sources.reduce((sum, b) => sum + b.waste, 0);
    expect(piled).toBeGreaterThan(150);
    run(state, { type: 'buildRoad', path: [{ x: 16, y: 7 }] });
    const r = month(state);
    expect(r.landfilled).toBe(piled + r.generated);
    expect(r.street).toBe(0);
    expect(sources.every((b) => b.waste === 0)).toBe(true);
  });
});

describe('sources that go keep their waste (GAME_DESIGN §5.1)', () => {
  it('bulldozing leaves the backlog on the anchor tile, collected later like old backlog', () => {
    const state = blankGame({ funds: 1_000_000 });
    const b = bigI(state, 4);
    b.waste = 77;
    b.wasteRemainder = 900;
    const before = stored(state);
    run(state, { type: 'bulldoze', rect: { x: 5, y: ROW + 1, w: 1, h: 1 } });
    expect(stored(state)).toBe(before);
    expect(streetWasteAt(state.waste, idx(state.world, 4, ROW))).toBe(77);
    // A building placed over the pile does not erase it; a landfill collects it.
    run(state, { type: 'placeBuilding', kind: 'water_pump', x: 4, y: ROW });
    expect(streetWasteAt(state.waste, idx(state.world, 4, ROW))).toBe(77);
    zoneLandfill(state, 10, LANDFILL_ROW, 2);
    const r = month(state);
    expect(r).toMatchObject({ storedStart: 77, generated: 0, landfilled: 77, street: 0, storedEnd: 77 });
    expect(state.waste.street).toEqual([]);
  });

  it('the city clearing an abandoned building, a rebuild onto a larger lot and a density change keep every unit', () => {
    const state = blankGame({ funds: 1_000_000 });
    const ctx = newContext();
    const ruin = stampBuilding(state, { x: 2, y: ROW, state: 'abandoned', abandonCause: 'decline', waste: 9 });
    clearBuilding(state, ctx, ruin as ZoneBuilding);
    expect(streetWasteAt(state.waste, idx(state.world, 2, ROW))).toBe(9);

    // A stage-3 house at (10, ROW) and three lower neighbours on a 2×3 block under the highway zoned high: stage 4
    // takes a 2×3 or 2×2 lot (AP-46), so the house rebuilds onto the block, absorbing them (P5-D08).
    expect(run(state, { type: 'zone', rect: { x: 10, y: ROW, w: 2, h: 3 }, zone: 'R', density: 'high' }).result.ok).toBe(true);
    const corners = [
      { x: 10, y: ROW, stage: 3 },
      { x: 11, y: ROW, stage: 1 },
      { x: 10, y: ROW + 1, stage: 2 },
      { x: 11, y: ROW + 1, stage: 3 },
    ] as const;
    const parts = corners.map((at, k) => stampBuilding(state, { ...at, kind: 'R', waste: 10 * (k + 1), wasteRemainder: 400 }) as ZoneBuilding);
    expect(mergedWaste(parts)).toEqual({ waste: 100, wasteRemainder: 999 });
    const before = stored(state);
    const [grower] = parts;
    const plan = growthLot(state, grower!, 4);
    expect(plan).toMatchObject({ inPlace: false, lot: { x: 10, y: ROW, w: 2, h: 3, facing: 0 }, absorbed: parts.slice(1).map((p) => p.id) });
    const big = rebuildBuilding(state, ctx, grower!, plan!, { power: 0, water: 0 });
    expect(big).toMatchObject({ stage: 4, w: 2, h: 3, state: 'construction', waste: 100, wasteRemainder: 999 });
    expect(parts.some((p) => state.buildingIndex.has(p.id))).toBe(false);
    expect(stored(state)).toBe(before);

    run(state, { type: 'zone', rect: { x: 20, y: ROW, w: 1, h: 1 }, zone: 'R', density: 'high' });
    const house = stampBuilding(state, { x: 20, y: ROW, stage: 3, waste: 5 });
    run(state, { type: 'setZoneDensity', rect: { x: 20, y: ROW, w: 1, h: 1 }, density: 'low' });
    expect(house.waste).toBe(5);
    expect(stored(state)).toBe(before + 5);
  });
});

describe('determinism, preview and the month system', () => {
  /** A town with every kind of handling and a few months of history. */
  function mixedTown(): GameState {
    const state = poweredTown();
    plant(state, 'recycling_center', RECYCLING_X);
    plant(state, 'waste_to_energy', BURNER_X);
    [0, 4, 8, 12].map((x) => bigI(state, x));
    stampBuilding(state, { x: 9, y: 20, waste: 40 }); // unreachable
    zoneLandfill(state, 16, LANDFILL_ROW, 4);
    return state;
  }

  it('the same city and commands give the same hash; previews, plans and capacities change nothing', () => {
    const a = mixedTown();
    const b = mixedTown();
    for (let m = 0; m < 12; m++) {
      month(a);
      month(b);
    }
    expect(hashState(a)).toBe(hashState(b));
    const hash = hashState(a);
    const previews: Command[] = [
      { type: 'bulldoze', rect: { x: 0, y: ROW, w: 8, h: 2 } },
      { type: 'dezone', rect: { x: 16, y: LANDFILL_ROW, w: 4, h: 2 } },
      { type: 'zoneLandfill', rect: { x: 0, y: 12, w: 4, h: 4 } },
      { type: 'placeBuilding', kind: 'waste_to_energy', x: 20, y: 20 },
    ];
    for (const cmd of previews) validateCommand(a, cmd);
    wasteCapacities(a);
    landfillIntakes(a);
    planWasteMonth(a);
    operatingExpenses(a);
    expect(hashState(a)).toBe(hash);
  });

  it('mass is conserved across months and command sequences that move it (A12)', () => {
    const state = mixedTown();
    const commands: Command[][] = [
      [{ type: 'bulldoze', rect: { x: 0, y: ROW, w: 1, h: 1 } }],
      [{ type: 'setFunding', department: 'waste', level: 0 }],
      [{ type: 'dezone', rect: { x: 16, y: LANDFILL_ROW, w: 4, h: 2 } }],
      [{ type: 'setFunding', department: 'waste', level: 55 }],
      [{ type: 'bulldoze', rect: { x: BURNER_X, y: HIGHWAY_ROW - 2, w: 1, h: 1 } }],
      [{ type: 'zoneLandfill', rect: { x: 20, y: LANDFILL_ROW, w: 2, h: 2 } }],
      [{ type: 'bulldoze', rect: { x: 0, y: 0, w: 32, h: 32 } }],
    ];
    let last = stored(state);
    for (let m = 0; m < 40; m++) {
      for (const cmd of commands[m % commands.length] ?? []) run(state, cmd);
      expect(stored(state)).toBe(last); // commands move waste, never create or destroy it
      const r = month(state);
      expect(r.storedStart).toBe(last);
      last = r.storedEnd;
    }
  });

  it('as a system the step runs at the month close; placed plants work once built', () => {
    const state = poweredTown();
    const systems: SimSystem[] = [{ name: 'construction', daily: completeConstructions }, utilitiesSystem, wasteSystem];
    const { h } = placeableSpec('waste_to_energy');
    expect(run(state, { type: 'placeBuilding', kind: 'waste_to_energy', x: BURNER_X, y: HIGHWAY_ROW - h }).result.ok).toBe(true);
    const b = bigI(state, 0);
    b.waste = 100;
    const days = BALANCE.time.daysPerMonth;
    for (let d = 0; d < days; d++) stepTick(state, [], systems); // the first month closes: still a site
    expect(b.waste).toBe(114);
    for (let d = 0; d < days; d++) stepTick(state, [], systems); // built on day 45: the second month burns
    const wte = state.buildings.find((x) => x.kind === 'waste_to_energy')!;
    expect(wte.state).toBe('active');
    expect(b.waste).toBe(0);
    expect(wte.output).toBe(1280);
  });
});

describe('summaries of the services window (P2-10)', () => {
  it('city generation is the sum of what the next month adds before remainders', () => {
    const state = poweredTown();
    bigI(state, 0);
    stampBuilding(state, { kind: 'R', x: 4, y: ROW });
    stampBuilding(state, { kind: 'C', x: 6, y: ROW, state: 'construction', readyAt: 99 });
    const r1 = generationMilliOf(state.buildings.find((b) => b.kind === 'R')!);
    expect(cityGenerationMilli(state)).toBe(BIG_I_MILLI + r1);
    // Whole units of a month equal the generated mass when no remainder carries over.
    for (const b of state.buildings) b.wasteRemainder = 0;
    const report = month(state);
    expect(report.generated).toBe(Math.floor(BIG_I_MILLI / 1000) + Math.floor(r1 / 1000));
  });

  it('street waste counts backlogs and piles; sources without road access are unreachable', () => {
    const state = poweredTown();
    const near = bigI(state, 0);
    const far = bigI(state, 10, 20);
    near.waste = 30;
    far.waste = 12;
    state.waste.street.push({ tile: idx(state.world, 4, ROW), amount: 5 }, { tile: idx(state.world, 20, 25), amount: 7 });
    expect(streetWaste(state)).toEqual({ total: 54, unreachable: 19 });
    const report = month(state); // no capacity at all: everything stays, split the same way
    expect(report.unreachable).toBe(streetWaste(state).unreachable);
    expect(report.street).toBe(streetWaste(state).total);
  });
});
