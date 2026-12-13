import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import type { LocalFireReport } from '../contracts.ts';
import type { SimEvent } from '../events.ts';
import { hashState } from '../hash.ts';
import { cloneRng, fork } from '../rng.ts';
import { blankGame, HIGHWAY_ROW, newContext, stampBuilding, stampPlaceable, stampPlant, wire } from '../rules/test-helpers.ts';
import { INCIDENT_SALT, type GameState } from '../state.ts';
import type { BuildingStage, DeveloperType } from '../types.ts';
import { totalStoredMass } from '../world/waste-store.ts';
import { coverageField, coverageSources, footprintStrength } from './coverage-field.ts';
import {
  baseFlammability,
  extinguishChance,
  findHotspots,
  fireHazard,
  fireRiskOf,
  flammability,
  flammabilityOf,
  hotCounts,
  hotspotBuildings,
  hotspotChance,
  hotspotOf,
  monthlyFires,
  randomFireChance,
} from './fires.ts';
import { incidentsSystem } from './incidents.ts';
import { stepTick, type SimSystem } from './tick.ts';
import { recomputeUtilities, utilitiesSystem } from './utilities.ts';

const F = BALANCE.fire;
const W = 32;
const DAYS = BALANCE.time.daysPerMonth;
const DRY = { water: true, abandoned: false, wastePoints: 0, ordinance: 1 } as const;
/** The close without growth, services and economy: the buildings stay what they are, only fires change them. */
const CLOSE: SimSystem[] = [utilitiesSystem, incidentsSystem];

/** A `w × h` hot mask of a 32×32 map: `tiles` hot tiles in a compact block from (x0, y0), row by row `cols` wide. */
function hotBlock(tiles: number, x0 = 10, y0 = 10, cols = 10): Uint8Array {
  const hot = new Uint8Array(W * W);
  for (let k = 0; k < tiles; k++) hot[(y0 + Math.floor(k / cols)) * W + x0 + (k % cols)] = 1;
  return hot;
}

/**
 * Factories (I, stage 1 of the bridge type IM: flammability 70, hot) in a block under the highway, with water (a pump and a plant),
 * `count` of them row by row ten wide from x 8; optionally a fire station at (x, y).
 */
function factories(count: number, station: { x: number; y: number } | null = null, seed = 1): GameState {
  const state = blankGame();
  state.incidents.rng = fork(seed, INCIDENT_SALT);
  stampPlant(state);
  stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
  if (station) stampPlaceable(state, 'fire_station', station.x, station.y);
  for (let k = 0; k < count; k++) stampBuilding(state, { kind: 'I', x: 8 + (k % 10), y: HIGHWAY_ROW + 1 + Math.floor(k / 10), stage: 1 });
  wire(state); // P4-01, P4-02: power lines and pipes, not the roads
  return state;
}

/**
 * Houses of stage `level` in three rows under the highway (x 3..26), with or without water; an optional fire station.
 * Low-wealth homes (R§, flammability 45, research 05): without water they are hot (45 × 1.25 ≥ 54), the bridge type R§§
 * (40) is not.
 */
function houses(seed: number, options: { water?: boolean; station?: { x: number; y: number } | null; level?: 1 | 2 | 3 } = {}): GameState {
  const state = blankGame();
  state.incidents.rng = fork(seed, INCIDENT_SALT);
  stampPlant(state);
  if (options.water ?? true) stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
  if (options.station) stampPlaceable(state, 'fire_station', options.station.x, options.station.y);
  for (const y of [HIGHWAY_ROW + 1, HIGHWAY_ROW + 2, HIGHWAY_ROW + 3]) {
    for (let x = 3; x <= 26; x++) if (state.world.building[y * W + x] === 0) stampBuilding(state, { kind: 'R', x, y, stage: options.level ?? 1, developer: 'R1' });
  }
  wire(state); // P4-01, P4-02: power lines and pipes, not the roads
  return state;
}

function fires(events: readonly SimEvent[]): LocalFireReport[] {
  return events.flatMap((e) => (e.kind === 'localFire' ? [e.fire] : []));
}

/** Closes `months` months with `systems`; the fires of each month. */
function playMonths(state: GameState, months: number, systems: readonly SimSystem[] = CLOSE): LocalFireReport[][] {
  const out: LocalFireReport[][] = [];
  for (let m = 0; m < months; m++) {
    const events: SimEvent[] = [];
    for (let d = 0; d < DAYS; d++) events.push(...stepTick(state, [], systems).events);
    out.push(fires(events));
  }
  return out;
}

describe('flammability (GAME_DESIGN §11, AP-10)', () => {
  it('R/C/I by developer type (P5-02, research 05), civic and utility kinds from the catalog', () => {
    const at = (kind: 'R' | 'C' | 'I', level: number, w = 1, developer?: DeveloperType) =>
      baseFlammability({ kind, stage: level as BuildingStage, w, h: w, ...(developer ? { developer } : {}) });
    // The type, not the stage or the lot: every stage of R§§ burns as 40; without a developer the zone's bridge type.
    expect([at('R', 1), at('R', 4), at('R', 8, 2)]).toEqual([40, 40, 40]);
    expect([at('R', 1, 1, 'R1'), at('R', 1, 1, 'R3')]).toEqual([45, 35]);
    expect([at('C', 1), at('C', 6, 1, 'Co3')]).toEqual([40, 35]);
    expect([at('I', 1), at('I', 3, 2)]).toEqual([70, 70]);
    expect([at('I', 1, 4, 'IA'), at('I', 1, 1, 'ID'), at('I', 3, 1, 'IHT')]).toEqual([50, 80, 45]);
    for (const [developer, value] of Object.entries(BALANCE.byType.flammability)) {
      const zone = BALANCE.developers.types[developer as DeveloperType].zone;
      expect(at(zone, 1, 1, developer as DeveloperType), developer).toBe(value);
    }
    expect(baseFlammability({ kind: 'fire_station', stage: 1, w: 1, h: 2 })).toBe(32);
    expect(baseFlammability({ kind: 'coal_plant', stage: 1, w: 4, h: 4 })).toBe(100);
    expect(baseFlammability({ kind: 'park', stage: 1, w: 1, h: 1 })).toBe(10);
  });

  it('without water × 1.25, abandoned × 1.5 (both × 1.875), street waste in points, the ordinance, at most 255', () => {
    expect(flammability(40, DRY)).toBe(40);
    expect(flammability(40, { ...DRY, water: false })).toBe(50);
    expect(flammability(40, { ...DRY, abandoned: true })).toBe(60);
    expect(flammability(40, { ...DRY, water: false, abandoned: true })).toBe(75);
    expect(flammability(40, { ...DRY, wastePoints: 10 })).toBeCloseTo(40 + 25.5);
    expect(flammability(40, { ...DRY, ordinance: 0.95 })).toBeCloseTo(38);
    expect(flammability(200, { ...DRY, water: false, abandoned: true })).toBe(F.max);
    // A stage-1 house without water crosses the hotspot threshold (45 × 1.25 = 56.25), a stage-2 one does not.
    expect(flammability(45, { ...DRY, water: false })).toBeGreaterThanOrEqual(F.hotspot.threshold);
    expect(flammability(40, { ...DRY, water: false })).toBeLessThan(F.hotspot.threshold);
  });

  it('of a building in a city: water from the network, abandonment, the street backlog, construction none', () => {
    const wet = houses(1);
    const dry = houses(1, { water: false });
    const house = (s: GameState) => s.buildings.find((b) => b.kind === 'R')!;
    expect(flammabilityOf(wet, house(wet))).toBe(45);
    expect(flammabilityOf(dry, house(dry))).toBeCloseTo(45 * F.noWater);
    house(wet).waste = BALANCE.waste.street.freePerBuilding + 4;
    expect(flammabilityOf(wet, house(wet))).toBeCloseTo(45 + 4 * F.wastePerPoint);
    expect(flammabilityOf(wet, house(wet), { waste: false })).toBe(45);
    house(wet).state = 'abandoned';
    house(wet).abandonCause = 'decline';
    expect(flammabilityOf(wet, house(wet), { waste: false })).toBeCloseTo(45 * F.abandoned);
    house(dry).state = 'construction';
    expect(flammabilityOf(dry, house(dry))).toBe(0);
  });

  it('Smoke Detectors lower every flammability by 5 % (ordinance, BALANCE §7 E)', () => {
    const state = factories(5);
    const before = state.buildings.filter((b) => b.kind === 'I').map((b) => flammabilityOf(state, b));
    state.economy.ordinances = ['smoke_detectors'];
    const after = state.buildings.filter((b) => b.kind === 'I').map((b) => flammabilityOf(state, b));
    expect(before.every((f) => f === BALANCE.byType.flammability.IM)).toBe(true);
    after.forEach((f, k) => expect(f / before[k]!).toBeCloseTo(0.95, 12));
    // The random chance follows: × 0.95, and the hazard reads the same numbers.
    expect(randomFireChance(after[0]!) / randomFireChance(before[0]!)).toBeCloseTo(0.95, 12);
    expect(fireHazard(state).flammability.get(state.buildings.find((b) => b.kind === 'I')!.id)).toBeCloseTo(0.95 * 70);
  });
});

describe('chances (BALANCE §19, AP-10)', () => {
  it('a hotspot: none below 40 hot tiles, 7 / 15 / 20 / 25 % at 40 / 50 / 70 / 100, linear between, 25 % above', () => {
    expect(hotspotChance(0)).toBe(0);
    expect(hotspotChance(39)).toBe(0);
    expect(hotspotChance(40)).toBeCloseTo(0.07);
    expect(hotspotChance(45)).toBeCloseTo(0.11);
    expect(hotspotChance(50)).toBeCloseTo(0.15);
    expect(hotspotChance(60)).toBeCloseTo(0.175);
    expect(hotspotChance(70)).toBeCloseTo(0.2);
    expect(hotspotChance(85)).toBeCloseTo(0.225);
    expect(hotspotChance(100)).toBeCloseTo(0.25);
    expect(hotspotChance(197)).toBeCloseTo(0.25);
  });

  it('a random fire: proportional to flammability; no water makes it 25 % likelier', () => {
    expect(randomFireChance(0)).toBe(0);
    expect(randomFireChance(F.random.per)).toBeCloseTo(F.random.chance);
    expect(randomFireChance(80) / randomFireChance(40)).toBeCloseTo(2);
    expect(randomFireChance(flammability(45, { ...DRY, water: false })) / randomFireChance(45)).toBeCloseTo(1.25);
  });

  it('putting out grows with the strength on the building: none beyond the radius, half at a station edge, 95 % from 100', () => {
    expect(extinguishChance(0)).toBe(0);
    expect(extinguishChance(-3)).toBe(0);
    expect(extinguishChance(25)).toBeCloseTo(0.2375);
    expect(extinguishChance(50)).toBeCloseTo(0.475);
    expect(extinguishChance(100)).toBeCloseTo(0.95);
    expect(extinguishChance(400)).toBeCloseTo(0.95);
    for (let s = 0; s < 200; s += 10) expect(extinguishChance(s + 10)).toBeGreaterThanOrEqual(extinguishChance(s));
    // Fire risk 0..100: flammability on the 0–255 scale, times what the strength would not put out.
    expect(fireRiskOf(255, 0)).toBe(100);
    expect(fireRiskOf(45, 0)).toBe(18);
    expect(fireRiskOf(80, 0)).toBe(31);
    expect(fireRiskOf(80, 100)).toBe(2);
  });
});

describe('hotspots on a synthetic map (BALANCE §19 P)', () => {
  it('39 hot tiles make no hotspot; 40 — one at 7 %; 100 — one at 25 %', () => {
    expect(findHotspots(W, W, hotBlock(39))).toEqual([]);
    const forty = findHotspots(W, W, hotBlock(40));
    expect(forty).toHaveLength(1);
    expect(forty[0]).toMatchObject({ tiles: 40 });
    expect(forty[0]!.chance).toBeCloseTo(0.07);
    const hundred = findHotspots(W, W, hotBlock(100));
    expect(hundred).toHaveLength(1);
    expect(hundred[0]).toMatchObject({ tiles: 100 });
    expect(hundred[0]!.chance).toBeCloseTo(0.25);
  });

  it('counts tiles within the radius 8 of a tile (tile centres): a far hot tile does not count', () => {
    const hot = new Uint8Array(W * W);
    hot[10 * W + 10] = 1;
    const counts = hotCounts(W, W, hot);
    expect(counts[10 * W + 18]).toBe(1); // 8 tiles east
    expect(counts[10 * W + 19]).toBe(0); // 9
    expect(counts[(10 + 6) * W + 10 + 6]).toBe(0); // √72 > 8
    expect(counts[(10 + 5) * W + 10 + 6]).toBe(1); // √61
    let disc = 0;
    for (const c of counts) disc += c;
    expect(disc).toBe(197);
  });

  it('two clusters far apart are two hotspots, most hot tiles first; their discs share no tile', () => {
    const hot = hotBlock(60, 0, 0, 6); // 6 wide, 10 high in the top-left corner
    for (let k = 0; k < 45; k++) hot[(20 + Math.floor(k / 9)) * W + 20 + (k % 9)] = 1;
    const spots = findHotspots(W, W, hot);
    expect(spots.map((s) => s.tiles)).toEqual([60, 45]);
    const [a, b] = spots;
    expect((a!.x - b!.x) ** 2 + (a!.y - b!.y) ** 2).toBeGreaterThan((2 * F.hotspot.radius) ** 2);
  });

  it('from buildings: 39 factories (flammability 70) make none, 40 one at 7 %; houses without water make one', () => {
    expect(fireHazard(factories(39)).hotspots).toEqual([]);
    const forty = fireHazard(factories(40));
    expect(forty.hotspots).toHaveLength(1);
    expect(forty.hotspots[0]!.tiles).toBe(40);
    expect(forty.hotspots[0]!.chance).toBeCloseTo(0.07);
    // 72 stage-1 houses: with water 45 (not hot), without 56 (hot).
    expect(fireHazard(houses(1)).hotspots).toEqual([]);
    expect(fireHazard(houses(1, { water: false })).hotspots.length).toBeGreaterThan(0);
  });

  it('are found again only when the hot tiles change (PLAN §8), not on every call', () => {
    const state = factories(50);
    const a = fireHazard(state).hotspots;
    expect(fireHazard(state).hotspots).toBe(a);
    // A house nearby (not hot) changes nothing; a factory more does.
    stampBuilding(state, { kind: 'R', x: 20, y: HIGHWAY_ROW + 1, stage: 1 });
    recomputeUtilities(state);
    expect(fireHazard(state).hotspots).toBe(a);
    stampBuilding(state, { kind: 'I', x: 18, y: HIGHWAY_ROW + 1, stage: 1 });
    recomputeUtilities(state);
    const b = fireHazard(state).hotspots;
    expect(b).not.toBe(a);
    expect(b[0]!.tiles).toBe(51);
  });

  it('a hotspot burns the active R/C/I with a tile in its disc; a building in it is told so', () => {
    const state = factories(50);
    const spot = fireHazard(state).hotspots[0]!;
    const inside = hotspotBuildings(state, spot);
    expect(inside.length).toBe(50);
    expect(inside.every((b) => b.kind === 'I' && b.state === 'active')).toBe(true);
    expect(hotspotOf(fireHazard(state), inside[0]!)).toBe(spot);
    expect(hotspotOf(fireHazard(state), { x: 28, y: 28, w: 1, h: 1 })).toBeNull();
  });
});

describe('fire stations (BALANCE §19 P)', () => {
  it('a station without a road gives 0.8 of its strength and radius; it needs no power or water', () => {
    const state = blankGame();
    // (10, 20): far from the highway, no road within reach.
    stampPlaceable(state, 'fire_station', 10, 20);
    stampPlaceable(state, 'fire_station', 20, HIGHWAY_ROW + 1);
    recomputeUtilities(state);
    const [far, near] = coverageSources(state, 'fire');
    expect(near).toMatchObject({ strength: 200, edge: 50, radius: 24 });
    expect(far!.strength).toBeCloseTo(160);
    expect(far!.edge).toBeCloseTo(40);
    expect(far!.radius).toBeCloseTo(19.2);
    expect(state.world.power[20 * W + 10]).toBe(0);
  });
});

describe('the month: ignition, putting out, burning (GAME_DESIGN §11)', () => {
  it('beyond every station a fire burns the building out; abandoned with cause fire, its backlog on the street', () => {
    let found: { seed: number; report: LocalFireReport } | null = null;
    for (let seed = 1; seed <= 400 && !found; seed++) {
      const state = factories(50, null, seed);
      const out = monthlyFires(state, newContext());
      if (out.length > 0) found = { seed, report: out[0]! };
    }
    expect(found).not.toBeNull();
    const state = factories(50, null, found!.seed);
    for (const b of state.buildings) if (b.kind === 'I') b.waste = 3;
    const before = totalStoredMass(state.buildings, state.waste);
    const ctx = newContext();
    const out = monthlyFires(state, ctx);
    for (const f of out) {
      expect(f).toMatchObject({ outcome: 'damaged', strength: 0, extinguishChance: 0 });
      const b = state.buildingIndex.get(f.buildingId)!;
      expect(b).toMatchObject({ state: 'abandoned', abandonCause: 'fire', waste: 0 });
      expect(state.waste.street.some((p) => p.tile === f.tile && p.amount === 3)).toBe(true);
    }
    expect(totalStoredMass(state.buildings, state.waste)).toBe(before);
    expect(ctx.events.filter((e) => e.kind === 'localFire')).toHaveLength(out.length);
  });

  it('paired towns, seeds 1–30, 24 months: in a station radius most fires go out, without one none does', () => {
    let without = { fires: 0, damaged: 0 };
    let covered = { fires: 0, damaged: 0, extinguished: 0 };
    for (let seed = 1; seed <= 30; seed++) {
      const a = playMonths(factories(50, null, seed), 24).flat();
      const b = playMonths(factories(50, { x: 13, y: HIGHWAY_ROW + 7 }, seed), 24).flat();
      without = { fires: without.fires + a.length, damaged: without.damaged + a.filter((f) => f.outcome === 'damaged').length };
      covered = {
        fires: covered.fires + b.length,
        damaged: covered.damaged + b.filter((f) => f.outcome === 'damaged').length,
        extinguished: covered.extinguished + b.filter((f) => f.outcome === 'extinguished').length,
      };
      for (const f of b) {
        expect(f.strength).toBeGreaterThanOrEqual(F.covered);
        expect(f.extinguishChance).toBeCloseTo(extinguishChance(f.strength));
      }
    }
    expect(without.fires).toBeGreaterThan(20);
    expect(without.damaged).toBe(without.fires);
    expect(covered.extinguished).toBeGreaterThan(covered.damaged * 3);
    expect(covered.damaged).toBeLessThan(without.damaged / 3);
  });

  it('a hotspot fire and the random ones: causes and chances as drawn; at most three a month', () => {
    const causes = new Set<string>();
    for (let seed = 1; seed <= 60; seed++) {
      const state = factories(50, null, seed);
      const spot = fireHazard(state).hotspots[0]!;
      for (const f of playMonths(state, 12).flat()) {
        causes.add(f.cause);
        if (f.cause === 'hotspot') expect(f.chance).toBeCloseTo(spot.chance);
        else expect(f.chance).toBeCloseTo(randomFireChance(f.flammability));
      }
    }
    expect([...causes].sort()).toEqual(['hotspot', 'random']);
    // Five sure hotspot fires in one month: the draws stop at the third fire.
    const state = factories(50, null, 3);
    const hazard = fireHazard(state);
    const sure = { ...hazard.hotspots[0]!, chance: 1 };
    const out = monthlyFires(state, newContext(), { ...hazard, hotspots: [sure, sure, sure, sure, sure] });
    expect(out).toHaveLength(F.maxPerMonth);
    expect(new Set(out.map((f) => f.buildingId)).size).toBe(F.maxPerMonth);
  });

  it('with the option off nothing burns and the incident stream does not move', () => {
    const state = factories(50, null, 7);
    state.options.localFires = false;
    const rng = cloneRng(state.incidents.rng);
    expect(playMonths(state, 36).flat()).toEqual([]);
    expect(state.incidents.rng).toEqual(rng);
    expect(state.buildings.every((b) => b.state === 'active')).toBe(true);
  });

  it('the same seed gives the same fires and the same city; the growth RNG never moves for a fire', () => {
    const play = () => {
      const state = factories(50, null, 11);
      const months = playMonths(state, 36);
      return { hash: hashState(state), months, rng: state.rng };
    };
    const a = play();
    const b = play();
    expect(a.months.flat().length).toBeGreaterThan(0);
    expect(b.months).toEqual(a.months);
    expect(b.hash).toBe(a.hash);
    expect(a.rng).toEqual(factories(50, null, 11).rng);
  });

  it('fires break out at any population: no ramp (P2-D56 removed)', () => {
    const state = houses(5, { water: false });
    state.stats.population = 0;
    expect(playMonths(state, 36).flat().length).toBeGreaterThan(0);
  });

  it('the fire field strength the month reads is the one of the inspector and the maps', () => {
    const state = factories(20, { x: 13, y: HIGHWAY_ROW + 3 });
    const field = coverageField(state, 'fire');
    const b = state.buildings.find((x) => x.kind === 'I')!;
    expect(footprintStrength(field, b)).toBeGreaterThan(F.covered);
  });
});
