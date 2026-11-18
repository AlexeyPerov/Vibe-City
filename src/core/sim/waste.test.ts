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
import { clearBuilding, mergeBuildings } from './growth-actions.ts';
import { completeConstructions } from './growth.ts';
import type { ZoneBuilding } from './growth-rules.ts';
import { stepTick, type SimSystem } from './tick.ts';
import { recomputeUtilities, utilitiesSystem } from './utilities.ts';
import {
  cityGenerationMilli,
  decomposeLandfills,
  generateWaste,
  generationMilliOf,
  landfillIntakes,
  mergedWaste,
  streetWaste,
  wasteCapacities,
  wasteMonthly,
  wasteSystem,
} from './waste.ts';

const W = BALANCE.waste;
const ROW = HIGHWAY_ROW + 1;
/** Row of the landfill strip: three tiles from the highway, still within the access radius. */
const LANDFILL_ROW = HIGHWAY_ROW + 3;
/** A big I (120 jobs · 120 milli) makes 14.4 units a month. */
const BIG_I_MILLI = 14_400;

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

/** A working (active) waste plant on the highway's north side, right above it, next to the producers. */
function plant(state: GameState, kind: CivicKind, x: number, extra: Partial<Building> = {}): Building {
  const { w, h } = placeableSpec(kind);
  const b = stampBuilding(state, { kind, x, y: HIGHWAY_ROW - h, w, h, ...extra });
  recomputeUtilities(state);
  return b;
}

function bigI(state: GameState, x: number, y = ROW): Building {
  return stampBuilding(state, { kind: 'I', x, y, w: 2, h: 2, level: 3 });
}

function zoneLandfill(state: GameState, x: number, y: number, w: number, h = 1): void {
  const { result } = run(state, { type: 'zoneLandfill', rect: { x, y, w, h } });
  expect(result.ok).toBe(true);
}

/** One month close of the waste step; the report always passes its invariant. */
function month(state: GameState): WasteMassReport {
  const report = wasteMonthly(state, newContext());
  expect(massReportIssue(report)).toBeNull();
  expect(report.storedEnd).toBe(totalStoredMass(state.buildings, state.waste));
  return report;
}

function stored(state: GameState): number {
  return totalStoredMass(state.buildings, state.waste);
}

describe('generation (GAME_DESIGN §5.1)', () => {
  it('milli-units per unit of capacity of active R/C/I only', () => {
    const at = (kind: 'R' | 'C' | 'I', level: 1 | 2 | 3, big = false, state: Building['state'] = 'active') =>
      ({ kind, level, w: big ? 2 : 1, h: big ? 2 : 1, state }) as Building;
    expect(generationMilliOf(at('R', 1))).toBe(8 * 40);
    expect(generationMilliOf(at('C', 2))).toBe(10 * 60);
    expect(generationMilliOf(at('I', 3, true))).toBe(BIG_I_MILLI);
    expect(generationMilliOf(at('R', 3, false, 'construction'))).toBe(0);
    expect(generationMilliOf(at('R', 3, false, 'abandoned'))).toBe(0);
    expect(generationMilliOf({ kind: 'primary_school', level: 1, w: 2, h: 2, state: 'active' })).toBe(0);
  });

  it('small sources keep a fixed-point remainder: a stage-1 house makes a unit every few months', () => {
    const state = blankGame();
    const house = stampBuilding(state, { x: 10, y: ROW });
    const units: number[] = [];
    for (let m = 0; m < 25; m++) units.push(generateWaste(house));
    // 320 milli a month: 0, 0, 0 (960), 1 (1280 → 280), ... — 25 · 320 = 8 000 = 8 whole units exactly.
    expect(units.slice(0, 4)).toEqual([0, 0, 0, 1]);
    expect(house.waste).toBe(8);
    expect(house.wasteRemainder).toBe(0);
    for (let m = 0; m < 1200; m++) generateWaste(house);
    expect(house.waste).toBe(8 + 384); // 100 years: nothing lost to rounding
  });

  it('masses never wrap', () => {
    const state = blankGame();
    const b = bigI(state, 4);
    expect(generateWaste(b)).toBe(14); // 14 400 milli
    b.waste = MAX_STORED_MASS;
    expect(() => generateWaste(b)).toThrow(RangeError);
  });
});

describe('the month: mass balance and queues (GAME_DESIGN §5.2)', () => {
  it('without any handling the waste stays on the street, generated and stored agree', () => {
    const state = blankGame();
    const near = bigI(state, 4);
    const far = bigI(state, 4, 20); // no road within reach
    const r1 = month(state);
    expect(r1).toMatchObject({ storedStart: 0, generated: 28, recycled: 0, burned: 0, decomposed: 0, storedEnd: 28 });
    expect(r1).toMatchObject({ street: 28, landfill: 0, unprocessed: 14, unreachable: 14, intakeCapacity: 0 });
    expect([near.waste, far.waste]).toEqual([14, 14]);
    const r2 = month(state);
    expect(r2.storedStart).toBe(r1.storedEnd);
  });

  it('recycling takes only new waste, at most 40% of it and its capacity × funding', () => {
    const state = poweredTown();
    plant(state, 'recycling_center', RECYCLING_X);
    const sources = [0, 2, 4, 6, 8].map((x) => bigI(state, x));
    sources[0]!.waste = 1000; // old backlog: recycling never touches it
    const r = month(state);
    expect(r.generated).toBe(70);
    expect(r.recycled).toBe(28); // floor(70 · 0.4) < 250
    expect(r.recyclingCapacity).toBe(250);
    // Queue in id order: the first two sources give their whole new 14; the old 1 000 stays.
    expect(sources.map((b) => b.waste)).toEqual([1000, 0, 14, 14, 14]);

    run(state, { type: 'setFunding', department: 'waste', level: 10 });
    const low = month(state);
    expect(low.recyclingCapacity).toBe(25);
    expect(low.recycled).toBe(25);
    run(state, { type: 'setFunding', department: 'waste', level: 0 });
    expect(month(state)).toMatchObject({ recycled: 0, recyclingCapacity: 0 });
  });

  it('recycling of old backlog alone is zero: a city that stopped producing gets no help from it', () => {
    const state = poweredTown();
    plant(state, 'recycling_center', RECYCLING_X);
    const b = bigI(state, 4);
    b.state = 'abandoned';
    b.abandonCause = 'decline';
    b.waste = 500;
    expect(month(state)).toMatchObject({ generated: 0, recycled: 0, storedEnd: 500 });
  });

  it('the waste-to-energy plant burns old backlog first, up to its capacity × funding; it makes no power yet', () => {
    const state = poweredTown();
    const supply = state.stats.powerSupply;
    const inc = plant(state, 'waste_to_energy', BURNER_X);
    expect(state.stats.powerSupply).toBe(supply); // a consumer, not a producer
    const a = bigI(state, 0);
    const b = bigI(state, 2);
    a.waste = 300;
    b.waste = 400;
    const r = month(state);
    // Old first in id order: a 300, b 200 of its 400 old; the new 28 stay.
    expect(r).toMatchObject({ burned: 500, incinerationCapacity: 500, generated: 28 });
    expect([a.waste, b.waste]).toEqual([14, 214]);

    run(state, { type: 'setFunding', department: 'waste', level: 50 });
    expect(month(state)).toMatchObject({ burned: 250, incinerationCapacity: 250 });
    run(state, { type: 'setFunding', department: 'waste', level: 100 });

    // Without power it does not work at all.
    run(state, { type: 'bulldoze', rect: { x: 28, y: HIGHWAY_ROW - 2, w: 1, h: 1 } });
    expect(month(state)).toMatchObject({ burned: 0, incinerationCapacity: 0 });
    expect(inc.state).toBe('active');
  });

  it('landfills decompose first, then take the rest tile by tile up to free room and intake × funding', () => {
    const state = blankGame({ funds: 1_000_000 });
    zoneLandfill(state, 10, LANDFILL_ROW, 3);
    const first = idx(state.world, 10, LANDFILL_ROW);
    state.waste.landfill = [{ tile: first, stored: 2000, remainder: 0 }];
    const b = bigI(state, 0);
    b.waste = 200;
    const r = month(state);
    // 2000 · 1.5% = 30 decompose before the intake; the month's intake does not decompose.
    expect(r.decomposed).toBe(30);
    expect(r.intakeCapacity).toBe(3 * W.landfill.intakePerTile);
    expect(r.landfilled).toBe(150);
    expect(state.waste.landfill.map((c) => [c.tile - first, c.stored])).toEqual([
      [0, 2020],
      [1, 50],
      [2, 50],
    ]);
    expect(b.waste).toBe(200 + 14 - 150);
    expect(r.landfillFree).toBe(3 * W.landfill.capacityPerTile - 2120);

    run(state, { type: 'setFunding', department: 'waste', level: 50 });
    // Half the intake: 75 of the 64 old and 14 new units.
    expect(month(state)).toMatchObject({ intakeCapacity: 3 * 25, landfilled: 75, street: 3 });
  });

  it('a full landfill takes nothing more and keeps its contents', () => {
    const state = blankGame({ funds: 1_000_000 });
    zoneLandfill(state, 10, LANDFILL_ROW, 1);
    const tile = idx(state.world, 10, LANDFILL_ROW);
    state.waste.landfill = [{ tile, stored: W.landfill.capacityPerTile, remainder: 0 }];
    // Fill it back to the brim each month: decomposition makes room for exactly what decayed.
    const b = bigI(state, 0);
    b.waste = 1000;
    const r = month(state);
    expect(r.decomposed).toBe(37); // 2500 · 15 = 37 500 milli
    expect(r.landfilled).toBe(37);
    expect(state.waste.landfill[0]!.stored).toBe(W.landfill.capacityPerTile);
    expect(state.waste.landfill[0]!.remainder).toBe(500);
  });

  it('a landfill without funding or road access stops taking waste but keeps decomposing', () => {
    const state = blankGame({ funds: 1_000_000 });
    zoneLandfill(state, 10, LANDFILL_ROW, 1);
    zoneLandfill(state, 10, 20, 1); // far from any road
    const near = idx(state.world, 10, LANDFILL_ROW);
    const far = idx(state.world, 10, 20);
    state.waste.landfill = [
      { tile: near, stored: 600, remainder: 0 },
      { tile: far, stored: 400, remainder: 0 },
    ];
    expect(landfillIntakes(state).map((t) => t.limit)).toEqual([50, 0]);
    run(state, { type: 'setFunding', department: 'waste', level: 0 });
    bigI(state, 0).waste = 100;
    const r = month(state);
    // 1.5% of 600 and of 400 is under the floor: each tile loses the floor of 25 (P2-D30).
    expect(r).toMatchObject({ intakeCapacity: 0, landfilled: 0, decomposed: 2 * W.landfill.decayMinPerTile });
  });

  it('decomposition keeps its remainder and eventually empties a tile, which leaves the list', () => {
    const state = blankGame({ funds: 1_000_000 });
    zoneLandfill(state, 10, LANDFILL_ROW, 1);
    const tile = idx(state.world, 10, LANDFILL_ROW);
    const full = W.landfill.capacityPerTile;
    state.waste.landfill = [{ tile, stored: full, remainder: 0 }];
    // 2500 · 15 = 37 500 milli: 37 units leave, 500 milli are carried; then 2463 · 15 + 500 = 37 445.
    expect(decomposeLandfills(state)).toBe(37);
    expect(state.waste.landfill[0]).toMatchObject({ stored: full - 37, remainder: 500 });
    expect(decomposeLandfills(state)).toBe(37);
    expect(state.waste.landfill[0]).toMatchObject({ stored: full - 74, remainder: 445 });
    let decomposed = 74;
    let months = 2;
    const tail: number[] = [];
    while (state.waste.landfill.length > 0) {
      const units = decomposeLandfills(state);
      decomposed += units;
      months += 1;
      if (state.waste.landfill.length > 0 && state.waste.landfill[0]!.stored < 1000) tail.push(units);
      expect(months).toBeLessThan(200);
    }
    // Below 1 667 units the share is under the floor: 25 a month, nothing carried (P2-D30), so a full
    // tile empties in about eight years instead of decades.
    expect(new Set(tail)).toEqual(new Set([W.landfill.decayMinPerTile]));
    expect(decomposed).toBe(full);
    expect(months).toBe(94);
  });

  it('a tile that takes waste loses only its share; the floor is for the tiles that take none (P2-D41)', () => {
    const state = blankGame({ funds: 1_000_000 });
    zoneLandfill(state, 10, LANDFILL_ROW, 2);
    const first = idx(state.world, 10, LANDFILL_ROW);
    const second = first + 1;
    state.waste.landfill = [
      { tile: first, stored: 600, remainder: 300 },
      { tile: second, stored: 400, remainder: 700 },
    ];
    // 14 units reach the first tile in tile order; the second takes nothing this month.
    const b = bigI(state, 0);
    b.waste = 0;
    b.wasteRemainder = 0;
    const r = month(state);
    expect(r.landfilled).toBe(14);
    // First: 600 · 15 + 300 = 9 300 milli → 9 units, 300 carried. Second: 400 · 15 + 700 = 6 700 milli
    // → 6, under the floor: 25 units and nothing carried.
    expect(r.decomposed).toBe(9 + W.landfill.decayMinPerTile);
    expect(state.waste.landfill).toEqual([
      { tile: first, stored: 600 - 9 + 14, remainder: 300 },
      { tile: second, stored: 400 - W.landfill.decayMinPerTile, remainder: 0 },
    ]);
    // The report's free room is that of the tiles after the month, the idle tile's floor included.
    expect(r.landfillFree).toBe(2 * W.landfill.capacityPerTile - (605 + 375));
  });

  it('a working landfill fills by its intake less the share: 50 a month into an empty tile', () => {
    const state = blankGame({ funds: 1_000_000 });
    zoneLandfill(state, 10, LANDFILL_ROW, 1);
    const tile = idx(state.world, 10, LANDFILL_ROW);
    const sources = [0, 2, 4, 6].map((x) => bigI(state, x)); // 57.6 a month, more than the tile takes
    const fill: number[] = [];
    for (let m = 0; m < 24; m++) {
      for (const s of sources) s.waste = 0; // the street stays empty: only the landfill matters here
      month(state);
      fill.push(state.waste.landfill.find((c) => c.tile === tile)?.stored ?? 0);
    }
    // Every month the tile takes its 50 and loses 1.5% of what it held: no floor eats the intake.
    for (let m = 1; m < fill.length; m++) {
      const share = Math.floor((fill[m - 1]! * W.landfill.decayPermille) / 1000);
      expect(fill[m]! - fill[m - 1]!).toBeGreaterThanOrEqual(W.landfill.intakePerTile - share - 1);
    }
    // Two years of the old floor (25 a month while under 1 667) would have left it at 600 at most.
    expect(fill.at(-1)).toBeGreaterThan(1000);
  });

  it('decomposeLandfills: the tiles given as taking waste lose the share, the others the idle rule', () => {
    const state = blankGame({ funds: 1_000_000 });
    zoneLandfill(state, 10, LANDFILL_ROW, 2);
    const a = idx(state.world, 10, LANDFILL_ROW);
    state.waste.landfill = [
      { tile: a, stored: 1000, remainder: 0 },
      { tile: a + 1, stored: 1000, remainder: 0 },
    ];
    expect(decomposeLandfills(state, undefined, new Set([a]))).toBe(15 + W.landfill.decayMinPerTile);
    expect(state.waste.landfill.map((c) => c.stored)).toEqual([985, 1000 - W.landfill.decayMinPerTile]);
  });
});

describe('overload and recovery (GAME_DESIGN §5.2, A13–A14)', () => {
  /**
   * A street off the highway: a road from (16, 5) down to (16, 16), four big I along it (x 17..18,
   * rows 9..16, out of the highway's reach) making 57.6 units a month, and landfill tiles under the
   * highway.
   */
  function district(landfillTiles: number): { state: GameState; sources: Building[] } {
    const state = blankGame({ funds: 1_000_000 });
    const path = [];
    for (let y = HIGHWAY_ROW + 1; y <= 16; y++) path.push({ x: 16, y });
    expect(run(state, { type: 'buildRoad', path }).result.ok).toBe(true);
    const sources = [9, 11, 13, 15].map((y) => bigI(state, 17, y));
    zoneLandfill(state, 0, LANDFILL_ROW, landfillTiles);
    return { state, sources };
  }

  it('over capacity the backlog grows; spare room after expansion brings it down, old waste first', () => {
    const { state } = district(1);
    const backlog: number[] = [];
    for (let m = 0; m < 6; m++) {
      const r = month(state);
      expect(r.landfilled).toBe(50);
      expect(r.unprocessed).toBeGreaterThan(0);
      backlog.push(r.street);
    }
    expect(backlog).toEqual([...backlog].sort((a, b) => a - b));
    expect(backlog.at(-1)).toBeGreaterThan(backlog[0]!);

    zoneLandfill(state, 1, LANDFILL_ROW, 3); // 4 tiles: 200 a month against 57.6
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
    expect(r.landfilled).toBe(200);
    expect(r.street).toBe(piled + r.generated - 200);
    while (month(state).street > 0) {
      /* the free reserve works the backlog off */
    }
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

  it('the city clearing an abandoned building, a merge and a density change keep every unit', () => {
    const state = blankGame({ funds: 1_000_000 });
    const ctx = newContext();
    const ruin = stampBuilding(state, { x: 2, y: ROW, state: 'abandoned', abandonCause: 'decline', waste: 9 });
    clearBuilding(state, ctx, ruin as ZoneBuilding);
    expect(streetWasteAt(state.waste, idx(state.world, 2, ROW))).toBe(9);

    const corners = [
      { x: 10, y: ROW },
      { x: 11, y: ROW },
      { x: 10, y: ROW + 1 },
      { x: 11, y: ROW + 1 },
    ];
    const parts = corners.map((at, k) => stampBuilding(state, { ...at, kind: 'R', level: 3, waste: 10 * (k + 1), wasteRemainder: 400 }) as ZoneBuilding);
    expect(mergedWaste(parts)).toEqual({ waste: 100, wasteRemainder: 999 });
    const before = stored(state);
    const big = mergeBuildings(state, ctx, parts, 10, ROW, { power: 0, water: 0 });
    expect(big.waste).toBe(100);
    expect(stored(state)).toBe(before);

    run(state, { type: 'zone', rect: { x: 20, y: ROW, w: 1, h: 1 }, zone: 'R', density: 'high' });
    const house = stampBuilding(state, { x: 20, y: ROW, level: 3, waste: 5 });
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
    [0, 2, 4, 6].map((x) => bigI(state, x));
    stampBuilding(state, { x: 9, y: 20, waste: 40 }); // unreachable
    zoneLandfill(state, 10, LANDFILL_ROW, 4);
    return state;
  }

  it('the same city and commands give the same hash; previews and capacities change nothing', () => {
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
      { type: 'dezone', rect: { x: 10, y: LANDFILL_ROW, w: 4, h: 1 } },
      { type: 'zoneLandfill', rect: { x: 0, y: 12, w: 4, h: 4 } },
      { type: 'placeBuilding', kind: 'waste_to_energy', x: 20, y: 20 },
    ];
    for (const cmd of previews) validateCommand(a, cmd);
    wasteCapacities(a);
    landfillIntakes(a);
    expect(hashState(a)).toBe(hash);
  });

  it('mass is conserved across months and command sequences that move it (A12)', () => {
    const state = mixedTown();
    const commands: Command[][] = [
      [{ type: 'bulldoze', rect: { x: 0, y: ROW, w: 1, h: 1 } }],
      [{ type: 'setFunding', department: 'waste', level: 0 }],
      [{ type: 'dezone', rect: { x: 10, y: LANDFILL_ROW, w: 4, h: 1 } }],
      [{ type: 'setFunding', department: 'waste', level: 55 }],
      [{ type: 'bulldoze', rect: { x: BURNER_X, y: HIGHWAY_ROW - 2, w: 1, h: 1 } }],
      [{ type: 'zoneLandfill', rect: { x: 14, y: LANDFILL_ROW, w: 2, h: 1 } }],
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
    expect(state.buildings.find((x) => x.kind === 'waste_to_energy')!.state).toBe('active');
    expect(b.waste).toBe(0);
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
