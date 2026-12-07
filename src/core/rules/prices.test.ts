// P3-01 (GAME_DESIGN proto-3 §1–§2, DECISIONS P3-D04): SC4 prices 1 : 1 in whole dollars — the start, zoning
// by density, roads and their fractional upkeep rounded once per line at the month close, the catalog's
// prices, upkeep and demolition, the proto-2 demolition of R/C/I and trees (AP-14) — and the one rule that
// ties them: what a command's preview says it costs is exactly what applying it charges.

import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { EXPENSE_LINES, PLACEABLE_KINDS, placeableSpec } from '../config/civic.ts';
import { ledgerClosing, ledgerIssue, monthReportIssue } from '../contracts.ts';
import { isMonthStart } from '../sim/clock.ts';
import { exactExpenses, lineUpkeepChange, operatingExpenses, roundMoney } from '../sim/finance.ts';
import { stepTick, SYSTEMS } from '../sim/tick.ts';
import { createNewGame, type GameState } from '../state.ts';
import { RoadType, ZONE_KEYS, type PlaceableKind } from '../types.ts';
import { idx } from '../world/world.ts';
import { demolitionCost } from './cmd-bulldoze.ts';
import type { Command } from './commands.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, shoreFor } from './test-helpers.ts';
import { validateCommand } from './validate.ts';
import { applyDepartmentFunding } from './cmd-finance.ts';

const M = BALANCE.money;
// The proto-3 catalog and the proto-4 water treatment plant (P4-00, `BALANCE.treatment`).
const CATALOG_TABLES = [...Object.values(BALANCE.catalog), BALANCE.treatment, { beach: BALANCE.beach }] as Readonly<Record<string, { cost: number; upkeep: number; demolish: number }>>[];

/** Preview, then apply: the preview's cost, the money that left and the capital outflow booked must agree. */
function charged(state: GameState, cmd: Command): number {
  const preview = validateCommand(state, cmd);
  expect(preview.ok, `${cmd.type}: ${JSON.stringify(preview.issues)}`).toBe(true);
  const capital = state.economy.ledger.capitalOutflows;
  const { result, spent } = run(state, cmd);
  expect(result).toEqual(preview);
  expect(spent).toBe(preview.cost);
  expect(state.economy.ledger.capitalOutflows - capital).toBe(preview.cost);
  expect(ledgerIssue(state.economy.ledger, state.economy.funds)).toBeNull();
  return spent;
}

/** Runs every system until the open month closes. */
function closeMonth(state: GameState): void {
  do stepTick(state, [], SYSTEMS);
  while (!isMonthStart(state.tick));
}

/** Sets `n` ordinary road tiles off the highway directly (the upkeep counts tiles, not commands). */
function paveTiles(state: GameState, n: number): void {
  const { world } = state;
  let left = n;
  for (let i = 0; i < world.road.length && left > 0; i++) {
    if (world.road[i] === RoadType.None) {
      world.road[i] = RoadType.Road;
      left -= 1;
    }
  }
  expect(left).toBe(0);
}

describe('the start (GAME_DESIGN proto-3 §1)', () => {
  it('a new city starts with 100 000 and an open ledger at 100 000; Hard is the only start, no difficulty to pick', () => {
    expect(BALANCE.economy.startingFunds).toBe(100_000);
    for (const size of [32, 64, 128] as const) {
      const state = createNewGame({ seed: 7, size });
      expect(state.economy.funds).toBe(100_000);
      expect(state.economy.ledger.openingFunds).toBe(100_000);
      expect(ledgerClosing(state.economy.ledger)).toBe(100_000);
    }
    expect(Object.keys(BALANCE)).not.toContain('difficulty');
  });
});

describe('zoning (BALANCE §10, X70)', () => {
  it('R, C and I cost 10 / 20 / 50 a tile by density; preview = charge; a repeat is free; dezoning costs 1', () => {
    expect(M.zoneCost).toEqual({ low: 10, medium: 20, high: 50 });
    expect(M.dezone).toBe(1);
    for (const zone of ZONE_KEYS) {
      for (const density of ['low', 'medium', 'high'] as const) {
        const state = blankGame();
        const rect = { x: 10, y: 10, w: 3, h: 2 };
        expect(charged(state, { type: 'zone', rect, zone, density }), `${zone} ${density}`).toBe(6 * M.zoneCost[density]);
        // The same zone and density again: nothing changes, nothing is paid.
        expect(validateCommand(state, { type: 'zone', rect, zone, density })).toMatchObject({ ok: false, cost: 0 });
        expect(charged(state, { type: 'dezone', rect })).toBe(6 * M.dezone);
      }
    }
  });

  it('a density change of zoned lots costs the target density; going back costs again, a repeat nothing', () => {
    const state = blankGame();
    const rect = { x: 4, y: 12, w: 4, h: 2 };
    charged(state, { type: 'zone', rect, zone: 'C' });
    expect(charged(state, { type: 'setZoneDensity', rect, density: 'high' })).toBe(8 * 50);
    expect(charged(state, { type: 'setZoneDensity', rect, density: 'medium' })).toBe(8 * 20);
    expect(validateCommand(state, { type: 'setZoneDensity', rect, density: 'medium' })).toMatchObject({ ok: false, cost: 0 });
    // Rezoning to another zone at the density the lots have: priced by that density.
    expect(charged(state, { type: 'zone', rect, zone: 'I', density: 'medium' })).toBe(8 * 20);
  });
});

describe('roads (BALANCE §4, §25)', () => {
  it('10 a tile, preview = charge; existing road and the highway are free', () => {
    expect(M.road).toEqual({ cost: 10, upkeep: 0.1 });
    const state = blankGame();
    const path = Array.from({ length: 6 }, (_, k) => ({ x: 7, y: HIGHWAY_ROW - 1 + k })); // crosses the highway
    expect(charged(state, { type: 'buildRoad', path })).toBe(5 * 10);
    expect(validateCommand(state, { type: 'buildRoad', path })).toMatchObject({ ok: false, cost: 0 });
  });

  it('upkeep 0.10 a tile a month, summed for the line and rounded once: 1 000 → 100, 7 → 1, 5 → 1, 4 → 0', () => {
    for (const [tiles, line] of [[1000, 100], [7, 1], [5, 1], [4, 0], [15, 2], [0, 0]] as const) {
      const state = createNewGame({ seed: 3, size: 64 });
      state.world.road.fill(RoadType.None);
      paveTiles(state, tiles);
      expect(exactExpenses(state).roads).toBeCloseTo(tiles * 0.1, 9);
      expect(operatingExpenses(state).roads, `${tiles} tiles`).toBe(line);
    }
  });

  it('the highway costs no upkeep', () => {
    const state = blankGame();
    expect(operatingExpenses(state).roads).toBe(0);
  });
});

describe('the month close rounds each line once and the ledger adds up (P3-D04)', () => {
  it('7 road tiles: 1 on the road line; closing = opening + taxes + draws − capital − operating − principal', () => {
    const state = blankGame();
    const path = Array.from({ length: 7 }, (_, k) => ({ x: 9, y: HIGHWAY_ROW + 1 + k }));
    charged(state, { type: 'buildRoad', path });
    charged(state, { type: 'zone', rect: { x: 10, y: 6, w: 2, h: 2 }, zone: 'R', density: 'medium' });
    expect(run(state, { type: 'takeLoan', amount: 10_000 }).result.ok).toBe(true);
    const ledger = structuredClone(state.economy.ledger);
    closeMonth(state);
    const report = state.economy.lastMonth!;
    expect(report.expenses.roads).toBe(1);
    expect(report.expenses.ordinances).toBe(0);
    expect(monthReportIssue(report)).toBeNull();
    const c = report.cashflow;
    expect(c.openingFunds).toBe(100_000);
    expect(c.capitalOutflows).toBe(ledger.capitalOutflows);
    expect(c.capitalOutflows).toBe(7 * 10 + 4 * 20);
    expect(c.loanDraws).toBe(ledger.loanDraws);
    expect(c.loanDraws).toBeGreaterThan(0);
    expect(c.principalPaid).toBeGreaterThan(0);
    expect(c.closingFunds).toBe(c.openingFunds + c.taxes + c.loanDraws - c.capitalOutflows - c.operatingExpenses - c.principalPaid);
    expect(c.closingFunds).toBe(state.economy.funds);
    // The new month opens at the close, with nothing moved yet.
    expect(state.economy.ledger.openingFunds).toBe(state.economy.funds);
    expect(ledgerIssue(state.economy.ledger, state.economy.funds)).toBeNull();
  });

  it('no remainder carries over: four tiles cost 0 every month, not 1 every third', () => {
    const state = blankGame();
    charged(state, { type: 'buildRoad', path: Array.from({ length: 4 }, (_, k) => ({ x: 9, y: HIGHWAY_ROW + 1 + k })) });
    for (let m = 0; m < 6; m++) {
      closeMonth(state);
      expect(state.economy.lastMonth!.expenses.roads).toBe(0);
    }
  });

  it('every line is whole; ordinances is a line of its own (P3-04 fills it), waste pays landfill (and P3-09 the fee)', () => {
    expect(EXPENSE_LINES).toContain('ordinances');
    expect(EXPENSE_LINES.indexOf('ordinances')).toBeLessThan(EXPENSE_LINES.indexOf('loanInterest'));
    const state = blankGame();
    paveTiles(state, 13);
    charged(state, { type: 'zoneLandfill', rect: { x: 20, y: 10, w: 3, h: 3 } });
    applyDepartmentFunding(state, 'waste', 35);
    const exact = exactExpenses(state);
    const rounded = operatingExpenses(state);
    for (const line of EXPENSE_LINES) {
      expect(Number.isInteger(rounded[line])).toBe(true);
      expect(Math.abs(rounded[line] - exact[line])).toBeLessThanOrEqual(0.5);
    }
    expect(exact.waste).toBeCloseTo(9 * 10 * 0.35, 9); // 9 tiles × 10 at 35 % (P3-02: proportional)
    expect(rounded.waste).toBe(32); // 31.5: a half goes up
    expect(rounded.roads).toBe(1); // 1.3
  });

  it('roundMoney: a half goes up, binary noise of a sum of rates does not cross a half', () => {
    expect([0.4, 0.5, 0.7, 1.5, 2.5, 99.5].map(roundMoney)).toEqual([0, 1, 1, 2, 3, 100]);
    let sum = 0;
    for (let k = 0; k < 45; k++) sum += 0.1; // 4.499999999999999…
    expect(roundMoney(sum)).toBe(5);
    expect(roundMoney(0.1 * 3 + 0.2)).toBe(1); // 0.5000000000000001
    expect(roundMoney(1.49999)).toBe(1);
  });

  it('a preview of more road or landfill tells the exact change of its rounded line', () => {
    const state = blankGame();
    paveTiles(state, 3); // 0.3 → 0
    expect(lineUpkeepChange(state, 'roads', 2 * M.road.upkeep)).toBe(1); // 0.5 → 1
    expect(lineUpkeepChange(state, 'roads', 1 * M.road.upkeep)).toBe(0); // 0.4 → 0
    expect(lineUpkeepChange(state, 'roads', 0)).toBe(0);
  });
});

describe('the catalog (GAME_DESIGN proto-3 §2): price, upkeep and demolition of every kind', () => {
  it('every kind is priced from the SC4 table: whole price, upkeep and demolition, demolition below the price', () => {
    const rows = new Map<string, { cost: number; upkeep: number; demolish: number }>();
    for (const table of CATALOG_TABLES) for (const [kind, n] of Object.entries(table)) rows.set(kind, n);
    expect([...rows.keys()].sort()).toEqual([...PLACEABLE_KINDS].sort());
    for (const kind of PLACEABLE_KINDS) {
      const spec = placeableSpec(kind);
      const n = rows.get(kind)!;
      expect({ cost: spec.cost, upkeep: spec.upkeep, demolish: spec.demolishCost }, kind).toEqual({ cost: n.cost, upkeep: n.upkeep, demolish: n.demolish });
      for (const v of [spec.cost, spec.upkeep, spec.demolishCost]) expect(Number.isSafeInteger(v) && v > 0, kind).toBe(true);
      expect(spec.demolishCost, kind).toBeLessThan(spec.cost);
    }
    // Spot checks against GAME_DESIGN §2.
    const priced = (k: PlaceableKind): [number, number] => [placeableSpec(k).cost, placeableSpec(k).upkeep];
    expect(priced('police_station')).toEqual([250, 125]);
    expect(priced('fire_headquarters')).toEqual([800, 250]);
    expect(priced('secondary_school')).toEqual([1050, 750]);
    expect(priced('medical_center')).toEqual([1100, 1200]);
    expect(priced('coal_plant')).toEqual([10_000, 250]);
    expect(priced('water_pump')).toEqual([1400, 350]);
    expect(priced('waste_to_energy')).toEqual([25_000, 1000]);
    expect(placeableSpec('police_post').demolishCost).toBe(6); // AP-19
  });

  it.each(PLACEABLE_KINDS)('%s: placing and demolishing charge what the preview says; its line grows by its upkeep', (kind) => {
    const spec = placeableSpec(kind);
    const state = blankGame();
    shoreFor(state, kind, 10, 10);
    const before = operatingExpenses(state);
    expect(charged(state, { type: 'placeBuilding', kind, x: 10, y: 10 })).toBe(spec.cost);
    // Upkeep at 100 % funding is the catalog's, under construction or not, on its own line.
    const after = operatingExpenses(state);
    expect(after[spec.expenseLine] - before[spec.expenseLine]).toBe(spec.upkeep);
    expect(charged(state, { type: 'bulldoze', rect: { x: 10, y: 10, w: 1, h: 1 } })).toBe(spec.demolishCost);
    expect(state.buildings).toEqual([]);
    expect(operatingExpenses(state)).toEqual(before);
  });

  it('landfill: 50 a tile to zone, 10 a tile a month whatever it holds (BALANCE §16, X37)', () => {
    expect(M.landfill).toEqual({ zoneCost: 50, upkeepPerTile: 10 });
    const state = blankGame();
    expect(charged(state, { type: 'zoneLandfill', rect: { x: 10, y: 10, w: 2, h: 3 } })).toBe(6 * 50);
    expect(operatingExpenses(state).waste).toBe(60);
  });
});

describe('demolition SC4 does not price: as in proto-2 (AP-14)', () => {
  it('road 5 and tree 5 a tile; R/C/I 10 × stage × tiles; abandoned 5 a tile; preview = charge', () => {
    expect(M.demolish).toEqual({ road: 5, tree: 5, buildingPerLevelTile: 10, abandonedPerTile: 5 });
    const state = blankGame();
    const { world } = state;
    charged(state, { type: 'buildRoad', path: [{ x: 3, y: 8 }, { x: 4, y: 8 }] });
    world.tree[idx(world, 6, 8)] = 1;
    world.tree[idx(world, 7, 8)] = 2;
    expect(charged(state, { type: 'bulldoze', rect: { x: 3, y: 8, w: 5, h: 1 } })).toBe(2 * 5 + 2 * 5);

    const house = stampBuilding(state, { kind: 'R', x: 10, y: 10, stage: 2 });
    const tower = stampBuilding(state, { kind: 'C', x: 12, y: 10, w: 2, h: 2, stage: 3 });
    const ruin = stampBuilding(state, { kind: 'I', x: 15, y: 10, w: 2, h: 2, stage: 3, state: 'abandoned' });
    expect([house, tower, ruin].map(demolitionCost)).toEqual([20, 120, 20]);
    expect(charged(state, { type: 'bulldoze', rect: { x: 10, y: 10, w: 7, h: 1 } })).toBe(20 + 120 + 20);
    expect(state.buildings).toEqual([]);
  });
});
