import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { defaultKindOf, placeableSpec } from '../config/civic.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, stampPlaceable } from '../rules/test-helpers.ts';
import type { GameState } from '../state.ts';
import { ALLOCATED_SERVICES, ZoneType, type ServiceKind, type TileIndex } from '../types.ts';
import { removeBuilding } from '../world/buildings.ts';
import { deserialize, parseSaveText } from '../../persistence/format.ts';
import { coverageField, sourceStrengthAt, strengthAt, withStations } from './coverage-field.ts';
import { diagnosticsContext, facilityDiagnostics } from './diagnostics.ts';
import { capacityOf } from './economy.ts';
import { airField } from './air.ts';
import { edgeDistance } from './edge-field.ts';
import { airTerm, recomputeFields, desirabilityTermsAt } from './fields.ts';
import { parkEffectAt, parkFields } from './parks.ts';
import {
  harmBand,
  HARM_BANDS,
  industryHarm,
  landfillHarm,
  parkLift,
  placedPollution,
  placementEffect,
  policeGain,
  pollutionHarm,
  serviceBase,
  serviceGain,
  type DesirabilityHarm,
} from './placement-effects.ts';
import { allocateService } from './services.ts';
import { cityCrime } from './social.ts';
import { BURNER_POLLUTION } from './waste-effects.ts';
import { applyDepartmentFunding } from '../rules/cmd-finance.ts';

const W = 32;
const at = (x: number, y: number): TileIndex => y * W + x;
const NEAR = HIGHWAY_ROW + 1;

function zone(state: GameState, x: number, y: number, w: number, h: number, z: 'R' | 'C' | 'I'): void {
  const r = run(state, { type: 'zone', rect: { x, y, w, h }, zone: z, density: 'high' });
  expect(r.result.ok).toBe(true);
}

/** What the harm says each tile loses (0 where it lists nothing). */
function lossMap(harm: DesirabilityHarm): Map<TileIndex, number> {
  return new Map(harm.tiles.map((t, k) => [t, harm.losses[k]!]));
}

/**
 * The air term each tile actually lost between two air fields (P3-08: desirability reads the signed air, so this
 * is what the breakdown shows from the next recompute on).
 */
function actualAirLoss(state: GameState, before: Float64Array): Float64Array {
  const { zone: zones } = state.world;
  const after = airField(state);
  const out = new Float64Array(after.length);
  for (let i = 0; i < after.length; i++) out[i] = airTerm(zones[i] ?? 0, before[i] ?? 0) - airTerm(zones[i] ?? 0, after[i] ?? 0);
  return out;
}

/** The preview and the field add the same stamps: they agree up to floating point. */
const EXACT = 1e-9;

const fixture = (name: string): GameState =>
  deserialize(parseSaveText(readFileSync(new URL(`../../../fixtures/saves/${name}.json`, import.meta.url), 'utf8')));

describe('pollution footprint of a placement (P2-D55, P3-08)', () => {
  it('a power plant: what its air then takes off homes, shops and lots', () => {
    const state = blankGame({ funds: 100_000 });
    zone(state, 2, NEAR, 10, 2, 'R');
    zone(state, 10, NEAR + 4, 6, 1, 'C'); // the row right below the 4×4 plant (rows NEAR..NEAR + 3)
    zone(state, 20, NEAR, 4, 2, 'I');
    for (const x of [3, 5, 7, 9, 11]) stampBuilding(state, { x, y: NEAR });
    stampBuilding(state, { kind: 'C', x: 12, y: NEAR + 4 });
    stampBuilding(state, { kind: 'I', x: 21, y: NEAR });
    recomputeFields(state);
    const plant = placeableSpec('coal_plant');
    const effect = placementEffect(state, 'coal_plant', 14, NEAR);
    expect(effect?.type).toBe('pollution');
    if (effect?.type !== 'pollution') return;
    const { harm } = effect;
    expect(effect.whileWorking).toBe(false);
    const predicted = lossMap(harm);
    const before = Float64Array.from(airField(state));
    expect(run(state, { type: 'placeBuilding', kind: 'coal_plant', x: 14, y: NEAR }).result.ok).toBe(true);
    const actual = actualAirLoss(state, before);
    const footprint = new Set<TileIndex>();
    for (let y = NEAR; y < NEAR + plant.h; y++) for (let x = 14; x < 14 + plant.w; x++) footprint.add(at(x, y));
    for (let i = 0; i < actual.length; i++) {
      if (footprint.has(i)) {
        expect(predicted.has(i)).toBe(false);
        continue;
      }
      const p = predicted.get(i);
      if (p === undefined) expect(actual[i]!, `tile ${i}`).toBeLessThan(HARM_BANDS[0] + EXACT);
      else expect(Math.abs(actual[i]! - p), `tile ${i}`).toBeLessThanOrEqual(EXACT);
    }
    // Every R and C building and empty lot with a tile losing a point or more is counted.
    const hit = (i: number): boolean => (predicted.get(i) ?? 0) >= HARM_BANDS[0];
    const homes = state.buildings.filter((b) => b.kind === 'R' && hit(at(b.x, b.y)));
    expect(homes.length).toBe(5); // 200 within 16 tiles of its edge: every house of the street
    expect(harm.homes).toBe(homes.length);
    expect(harm.residents).toBe(homes.length * capacityOf({ kind: 'R', stage: 1, w: 1, h: 1 }));
    expect(harm.shops).toBe(1);
    let lots = 0;
    for (let i = 0; i < state.world.zone.length; i++) {
      const z = state.world.zone[i];
      if ((z === ZoneType.R || z === ZoneType.C) && state.world.building[i] === 0 && hit(i)) lots += 1;
    }
    expect(harm.lots).toBe(lots);
    // Industry minds air little (IM ±5): its tiles lose at most its range; roads and bare land count as homes would.
    const rangeI = BALANCE.desirability.range.I.air;
    expect(predicted.get(at(21, NEAR)) ?? 0).toBeLessThanOrEqual(rangeI.plus + rangeI.minus);
    expect(predicted.has(at(15, HIGHWAY_ROW))).toBe(true);
    // The largest loss: next to the plant a home loses the whole range above the tolerance and more.
    const strongest = Math.max(...[...predicted.entries()].filter(([i]) => state.world.zone[i] === ZoneType.R).map(([, l]) => l));
    expect(harm.most).toBe(Math.round(strongest));
    expect(harm.most).toBeGreaterThanOrEqual(50);
  });

  it('a tile already at the worst loses nothing more; the bands come from the loss; replaced tiles are left out', () => {
    const state = blankGame({ funds: 100_000 });
    zone(state, 10, NEAR, 2, 1, 'R');
    const house = stampBuilding(state, { x: 10, y: NEAR });
    stampPlaceable(state, 'coal_plant', 12, NEAR + 6); // 200 on its footprint: (12, NEAR + 5) is at 187.5 already
    recomputeFields(state);
    const { w, h } = placeableSpec('coal_plant');
    const harm = pollutionHarm(state, [{ x: 16, y: NEAR, w, h, ...placedPollution('coal_plant')! }], [at(10, NEAR)]);
    const loss = lossMap(harm);
    expect(loss.has(at(12, NEAR + 5))).toBe(false); // beyond `bad` already: nothing left to take
    expect(loss.has(at(10, NEAR))).toBe(false); // replaced: not counted
    expect(loss.get(at(11, NEAR))).toBeCloseTo(airTerm(ZoneType.R, airField(state)[at(11, NEAR)]!) - airTerm(ZoneType.R, airField(state)[at(11, NEAR)]! + 200 * (1 - 5 / 16)), 9);
    expect(harm.homes).toBe(0);
    expect(state.buildingIndex.get(house.id)).toBeDefined();
    expect([0.5, 1, 6.9, 7, 20.9, 21, 60].map(harmBand)).toEqual([0, 0, 0, 1, 1, 2, 2]);
    for (const l of harm.losses) expect(l).toBeGreaterThanOrEqual(HARM_BANDS[0]);
  });

  it('waste plants pollute only while they work; parks and clean plants have no pollution effect', () => {
    const state = blankGame({ funds: 100_000 });
    const effect = placementEffect(state, 'waste_to_energy', 10, NEAR);
    expect(effect).toMatchObject({ type: 'pollution', whileWorking: true });
    expect(placedPollution('waste_to_energy')).toEqual(BURNER_POLLUTION);
    expect(placedPollution('waste_to_energy')).toEqual(placeableSpec('waste_to_energy').air);
    // SC4 air 1 : 1 (BALANCE §14–§16): coal 200 / 16, recycling 4 / 3, the pump 1 / 1.
    expect(placedPollution('coal_plant')).toEqual({ strength: 200, radius: 16 });
    expect(placementEffect(state, 'coal_plant', 10, NEAR)).toMatchObject({ type: 'pollution', whileWorking: false });
    expect(placedPollution('recycling_center')).toEqual({ strength: 4, radius: 3 });
    expect(placementEffect(state, 'recycling_center', 10, NEAR)).toMatchObject({ type: 'pollution', whileWorking: true });
    expect(placedPollution('water_pump')).toEqual({ strength: 1, radius: 1 });
    expect(placedPollution('wind_turbine')).toBeNull();
    expect(placedPollution('large_park')).toBeNull(); // it cleans: its effect is the park line
    expect(placementEffect(state, 'large_park', 10, NEAR)?.type).toBe('park');
  });

  it('industry on new I lots: what buildings of the top stage of the density there would add, as the air field counts it', () => {
    const state = blankGame({ funds: 100_000 });
    zone(state, 4, NEAR, 6, 2, 'R');
    for (const x of [4, 6, 8]) stampBuilding(state, { x, y: NEAR });
    // A coal plant across the highway: the homes are over the tolerance already, so a stage-1 factory costs them.
    stampPlaceable(state, 'coal_plant', 12, 0);
    recomputeFields(state);
    const lots = [at(10, NEAR), at(11, NEAR), at(10, NEAR + 1), at(11, NEAR + 1)];
    // Low density grows farms (P5-02: IA, no air): nothing to price.
    expect(industryHarm(state, lots)).toMatchObject({ stage: 1, tiles: [], homes: 0 });
    // Medium density grows factories up to stage 2 (`stages.bands`): their air is what the preview prices.
    const harm = industryHarm(state, lots, 'medium');
    expect(harm.stage).toBe(2);
    const predicted = lossMap(harm);
    expect(harm.homes).toBeGreaterThan(0);
    for (const i of lots) expect(predicted.has(i)).toBe(false);
    const before = Float64Array.from(airField(state));
    zone(state, 10, NEAR, 2, 2, 'I');
    for (const i of lots) stampBuilding(state, { kind: 'I', x: i % W, y: Math.floor(i / W), stage: 2 });
    const actual = actualAirLoss(state, before);
    for (let i = 0; i < actual.length; i++) {
      if (lots.includes(i)) continue;
      const p = predicted.get(i);
      if (p === undefined) expect(actual[i]!, `tile ${i}`).toBeLessThan(HARM_BANDS[0] + EXACT);
      else expect(Math.abs(actual[i]! - p), `tile ${i}`).toBeLessThanOrEqual(EXACT);
    }
    // Lots that are industrial already add nothing new.
    expect(industryHarm(state, lots, 'medium').tiles).toEqual([]);
  });
});

describe('landfill NIMBY of new landfill tiles (P2-D55, P3-09)', () => {
  it('the landfill term of each tile with the new tiles against without them, an older landfill nearby included', () => {
    const state = blankGame({ funds: 100_000 });
    zone(state, 2, NEAR, 14, 2, 'R');
    zone(state, 2, NEAR + 2, 4, 1, 'C');
    for (const x of [2, 4, 6, 8, 10, 12, 14]) stampBuilding(state, { x, y: NEAR });
    // An old landfill in the far corner: its NIMBY (−100 within 32) barely reaches the homes.
    expect(run(state, { type: 'zoneLandfill', rect: { x: 28, y: 28, w: 2, h: 2 } }).result.ok).toBe(true);
    recomputeFields(state);
    const tiles = [at(20, NEAR + 8), at(21, NEAR + 8), at(20, NEAR + 9), at(21, NEAR + 9)];
    const harm = landfillHarm(state, tiles);
    const predicted = lossMap(harm);
    const box: TileIndex[] = [];
    for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) box.push(at(x, y));
    const termBefore = new Map(box.map((i) => [i, desirabilityTermsAt(state, i % W, Math.floor(i / W)).landfill]));
    expect(run(state, { type: 'zoneLandfill', rect: { x: 20, y: NEAR + 8, w: 2, h: 2 } }).result.ok).toBe(true);
    for (const i of box) {
      if (tiles.includes(i)) continue;
      const actual = termBefore.get(i)! - desirabilityTermsAt(state, i % W, Math.floor(i / W)).landfill;
      const p = predicted.get(i) ?? 0;
      if (actual >= HARM_BANDS[0]) expect(p, `tile ${i}`).toBe(actual);
      else expect(predicted.has(i), `tile ${i}`).toBe(false);
    }
    const onLots = [...predicted.entries()].filter(([i]) => state.world.zone[i] === ZoneType.R || state.world.zone[i] === ZoneType.C);
    expect(harm.most).toBe(Math.round(Math.max(...onLots.map(([, l]) => l))));
    expect(harm.homes).toBe(state.buildings.filter((b) => b.kind === 'R' && predicted.has(at(b.x, b.y))).length);
    expect(harm.homes).toBeGreaterThan(0);
    // Next to the old landfill the term is at its floor (−24 as on homes) already: nothing changes there.
    expect(desirabilityTermsAt(state, 27, 28).landfill).toBe(-BALANCE.parks.cap.R);
    expect(predicted.has(at(27, 28))).toBe(false);
    // The far homes lose the most: the new landfill takes them to the floor.
    expect(harm.most).toBe(BALANCE.parks.cap.R);
  });
});

/** A working facility of `service` (its default kind) stamped finished at (x, y): road from the layer, power and water set on it. */
function stampWorking(state: GameState, service: ServiceKind, x: number, y: number): void {
  stampPlaceable(state, defaultKindOf(service), x, y);
  state.world.water[y * state.world.width + x] = 1;
  state.world.power[y * state.world.width + x] = 1;
}

describe('service gain of a placement (P2-D55)', () => {
  it('a clinic beyond the reach of the only one: exactly what the allocation serves more once it works', () => {
    const state = blankGame({ funds: 100_000 });
    zone(state, 0, NEAR, W, 2, 'R');
    for (let x = 0; x < W; x += 2) stampBuilding(state, { x, y: NEAR, stage: 3 });
    stampWorking(state, 'health', 0, NEAR + 2);
    const before = allocateService(state, 'health');
    expect(before.consumers.some((c) => c.gap === 'out_of_range')).toBe(true);
    const gain = serviceGain(state, 'clinic', 26, NEAR + 2)!;
    // 500 places within 24 tiles of its centre (P3-07).
    expect(gain).toMatchObject({ service: 'health', capacity: placeableSpec('clinic').places, radius: placeableSpec('clinic').radius });
    expect(gain.gain).toBeGreaterThan(0);
    expect(gain.unservedInReach).toBe(gain.gain); // capacity to spare: everyone short in its reach
    stampWorking(state, 'health', 26, NEAR + 2);
    const after = allocateService(state, 'health');
    expect(after.served - before.served).toBe(gain.gain);
    const placed = state.buildings.at(-1)!;
    const diag = facilityDiagnostics(state, diagnosticsContext(state), placed);
    expect(diag.demandInReach).toBe(gain.demandInReach);
    expect(diag.served).toBe(gain.served);
    // A second clinic there now serves nobody new.
    expect(serviceGain(state, 'clinic', 28, NEAR + 2)!.gain).toBe(0);
    // Police has no places (P3-05): no service gain, its own effect instead.
    expect(serviceGain(state, 'police_station', 28, NEAR + 2)).toBeNull();
  });

  it('a short-funded station at its limit: the new one relieves it, and the gain still matches the allocation', () => {
    const state = blankGame({ funds: 100_000 });
    applyDepartmentFunding(state, 'health', 20);
    zone(state, 0, NEAR, W, 2, 'R');
    // Stage-6 homes of 35 residents (AP-47): 4 patients each, 128 in all.
    for (let x = 0; x < W; x += 2) {
      stampBuilding(state, { x, y: NEAR, stage: 6 });
      stampBuilding(state, { x, y: NEAR + 1, stage: 6 });
    }
    stampWorking(state, 'health', 14, NEAR + 2);
    // Its ambulances at 100 % (24 tiles), its staff at 20 % (100 places): more patients in reach than places.
    state.buildings.at(-1)!.fleetFunding = 100;
    const before = allocateService(state, 'health');
    expect(before.consumers.some((c) => c.gap === 'over_capacity')).toBe(true);
    const base = serviceBase(state, 'health');
    // The new one starts at the department's 20 % for both: 100 places within 4.8 tiles.
    const gain = serviceGain(state, 'clinic', 6, NEAR + 2, base)!;
    expect(gain).toMatchObject({ capacity: 100, radius: 4.8 });
    stampWorking(state, 'health', 6, NEAR + 2);
    expect(allocateService(state, 'health').served - before.served).toBe(gain.gain);
    expect(gain.served).toBeGreaterThanOrEqual(gain.gain - 1e-9);
  });

  it('a new school or clinic of a striking department counts at 20 % of its places, its radius untouched', () => {
    const state = blankGame({ funds: 100_000 });
    zone(state, 0, NEAR, W, 2, 'R');
    for (let x = 0; x < W; x += 2) stampBuilding(state, { x, y: NEAR, stage: 3 });
    expect(serviceGain(state, 'clinic', 6, NEAR + 2)).toMatchObject({ capacity: 500, radius: 24 });
    state.economy.strikes.health = { untilTick: 9999 };
    const gain = serviceGain(state, 'clinic', 6, NEAR + 2)!;
    expect(gain).toMatchObject({ capacity: 100, radius: 24 });
    stampWorking(state, 'health', 6, NEAR + 2);
    expect(allocateService(state, 'health').facilities[0]).toMatchObject({ places: 500, effective: 100, served: gain.served });
  });

  it('with Shift the houses it replaces are gone: the gain is on the homes that stay', () => {
    const state = blankGame({ funds: 100_000 });
    zone(state, 0, NEAR, W, 2, 'R');
    for (let x = 0; x < W; x += 2) stampBuilding(state, { x, y: NEAR, stage: 3 });
    stampWorking(state, 'health', 0, NEAR + 2);
    const before = allocateService(state, 'health');
    // The 2×2 clinic on tiles 20..21 of the house row takes the house at x 20.
    const { w } = placeableSpec('clinic');
    const replaced = state.buildings.filter((b) => b.kind === 'R' && b.x >= 20 && b.x < 20 + w).map((b) => b.id);
    expect(replaced).toHaveLength(1);
    const gain = serviceGain(state, 'clinic', 20, NEAR, undefined, replaced)!;
    expect(gain.gain).toBeGreaterThan(0);
    const replacedServed = before.consumers.filter((c) => replaced.includes(c.id)).reduce((sum, c) => sum + c.served, 0);
    // The real thing: the clinic put there with Shift, finished and working.
    expect(run(state, { type: 'placeBuilding', kind: 'clinic', x: 20, y: NEAR, replace: true }).result.ok).toBe(true);
    for (const id of replaced) expect(state.buildingIndex.has(id)).toBe(false);
    const clinic = state.buildings.find((b) => b.kind === 'clinic' && b.x === 20)!;
    clinic.state = 'active';
    // The placement recomputed the utilities of a map without plants: power and water by hand again.
    for (const i of [at(20, NEAR), at(0, NEAR + 2)]) {
      state.world.power[i] = 1;
      state.world.water[i] = 1;
    }
    expect(allocateService(state, 'health').served - (before.served - replacedServed)).toBe(gain.gain);
  });

  it('demo-64: for free spots with a road, every allocated service matches a working building stamped there', () => {
    const base = fixture('demo-64');
    const { width, height } = base.world;
    // Spots where the footprint of every service's kind fits (fire 1×2, school and clinic 2×2)
    // and has road access: an access tile in the part all of them share (the fire station's 1×2).
    const kinds = ALLOCATED_SERVICES.map((s) => placeableSpec(defaultKindOf(s)));
    const box = (x: number, y: number, w: number, h: number): TileIndex[] => {
      const tiles: TileIndex[] = [];
      for (let ty = y; ty < y + h; ty++) for (let tx = x; tx < x + w; tx++) tiles.push(ty * width + tx);
      return tiles;
    };
    const [maxW, maxH] = [Math.max(...kinds.map((k) => k.w)), Math.max(...kinds.map((k) => k.h))];
    const [minW, minH] = [Math.min(...kinds.map((k) => k.w)), Math.min(...kinds.map((k) => k.h))];
    const spots: { x: number; y: number }[] = [];
    for (let y = 0; y + maxH <= height && spots.length < 6; y += 5) {
      for (let x = 0; x + maxW <= width && spots.length < 6; x += 7) {
        const free = box(x, y, maxW, maxH).every((i) => base.world.building[i] === 0 && base.world.road[i] === 0);
        if (free && box(x, y, minW, minH).some((i) => base.world.access[i] === 1)) spots.push({ x, y });
      }
    }
    expect(spots.length).toBeGreaterThanOrEqual(4);
    let anyGain = false;
    for (const service of ALLOCATED_SERVICES) {
      const prepared = serviceBase(base, service);
      for (const { x, y } of spots) {
        const kind = defaultKindOf(service);
        const gain = serviceGain(base, kind, x, y, prepared)!;
        const state = fixture('demo-64');
        const before = allocateService(state, service).served;
        stampPlaceable(state, kind, x, y);
        state.world.power[y * width + x] = 1;
        state.world.water[y * width + x] = 1;
        expect(allocateService(state, service).served - before, `${service} at ${x},${y}`).toBe(gain.gain);
        if (gain.gain > 0) anyGain = true;
      }
    }
    expect(anyGain).toBe(true);
  });
});

describe('police gain of a placement (P3-05)', () => {
  /** A row of houses under the highway (education 30), unemployment 10 %. */
  function homes(): GameState {
    const state = blankGame({ funds: 100_000 });
    zone(state, 0, NEAR, W, 2, 'R');
    for (let x = 0; x < W; x += 2) stampBuilding(state, { x, y: NEAR, stage: 3, education: 30 });
    state.stats.unemployment = 0.1;
    return state;
  }

  it('the field with the new station and the crime of every home it reaches: what cityCrime gives once it stands', () => {
    const state = homes();
    stampPlaceable(state, 'police_post', 0, NEAR + 2);
    const before = cityCrime(state).byId;
    const gain = policeGain(state, 'police_station', 24, NEAR + 2);
    expect(gain).toMatchObject({ strength: 200, radius: 24 });
    expect(gain.source).toMatchObject({ id: state.nextBuildingId, cx: 25.5, cy: NEAR + 3 });
    // The field with it: the moment's field plus its own strength on every tile.
    const field = withStations(state, 'police', [gain.source!]);
    const base = coverageField(state, 'police');
    for (const x of [0, 10, 20, 30]) {
      expect(strengthAt(field, x, NEAR)).toBeCloseTo(strengthAt(base, x, NEAR) + sourceStrengthAt(gain.source!, x, NEAR), 10);
    }
    // Stamped there and finished: the homes whose crime fell are those it counted, by those amounts.
    stampPlaceable(state, 'police_station', 24, NEAR + 2);
    const after = cityCrime(state).byId;
    const homesOf = state.buildings.filter((b) => b.kind === 'R');
    const fell = homesOf.filter((b) => after.get(b.id)! < before.get(b.id)!);
    expect(gain.homes).toBe(fell.length);
    expect(gain.homes).toBeGreaterThan(0);
    expect(gain.residents).toBe(fell.reduce((n, b) => n + capacityOf(b), 0));
    const drops = fell.map((b) => before.get(b.id)! - after.get(b.id)!);
    expect(gain.most).toBe(Math.max(...drops));
    expect(gain.mean).toBeCloseTo(drops.reduce((a, b) => a + b, 0) / drops.length, 10);
    expect(gain.inReach).toBeGreaterThanOrEqual(gain.homes);
    // Never more than half of a home's crime (AP-05).
    for (const b of fell) expect(after.get(b.id)! * 2).toBeGreaterThanOrEqual(before.get(b.id)! - 1);
    // The placement effect of the tool is this gain.
    expect(placementEffect(state, 'police_post', 12, NEAR + 2)).toMatchObject({ type: 'police' });
  });

  it('with Shift the homes it replaces are left out; at 0 % funding it gives nothing', () => {
    const state = homes();
    const replaced = state.buildings.filter((b) => b.kind === 'R' && b.x >= 10 && b.x < 13).map((b) => b.id);
    const full = policeGain(state, 'police_station', 10, NEAR);
    const without = policeGain(state, 'police_station', 10, NEAR, replaced);
    expect(without.homes).toBe(full.homes - replaced.length);
    applyDepartmentFunding(state, 'police', 0);
    expect(policeGain(state, 'police_station', 10, NEAR + 2)).toMatchObject({ source: null, strength: 0, homes: 0, inReach: 0 });
  });
});

describe('park lift of a placement (P2-D55, P3-08)', () => {
  it('the park term of every home and shop lot it reaches, with it and without it, under the caps and funding', () => {
    const state = blankGame({ funds: 100_000 });
    zone(state, 2, NEAR, 24, 3, 'R');
    zone(state, 2, NEAR + 3, 24, 1, 'C');
    zone(state, 26, NEAR, 2, 3, 'I');
    // Two plazas across the highway, side by side: the lots near them already get the caps.
    stampPlaceable(state, 'plaza', 2, 2);
    stampPlaceable(state, 'plaza', 6, 2);
    const px = 12;
    const py = NEAR + 1;
    const r = placeableSpec('lawn').radius; // Res 30 / 15, Com 20 / 10
    for (const parks of [100, 50]) {
      applyDepartmentFunding(state, 'parks', parks);
      const lift = parkLift(state, 'lawn', px, py);
      const before = parkFields(state);
      const lawn = stampBuilding(state, { kind: 'lawn', x: px, y: py });
      const after = parkFields(state)!;
      removeBuilding(state, lawn.id);
      let lots = 0;
      let lifted = 0;
      let capped = 0;
      let most = 0;
      for (let y = 0; y < W; y++) {
        for (let x = 0; x < W; x++) {
          const i = at(x, y);
          const z = state.world.zone[i];
          if ((z !== ZoneType.R && z !== ZoneType.C) || (x === px && y === py)) continue;
          const key = z === ZoneType.R ? 'R' : 'C';
          if (parkEffectAt('lawn', key, edgeDistance({ x: px, y: py, w: 1, h: 1 }, x, y)) <= 0) continue;
          lots += 1;
          const gain = (after[key][i] ?? 0) - (before?.[key][i] ?? 0);
          if (gain > 1e-9) {
            lifted += 1;
            most = Math.max(most, gain);
          } else capped += 1;
        }
      }
      expect(lift).toEqual({ radius: r, lots, lifted, most: Math.round(most), capped });
      expect(lift.lifted).toBeGreaterThan(0);
      expect(lift.capped).toBeGreaterThan(0);
    }
    applyDepartmentFunding(state, 'parks', 0);
    expect(parkLift(state, 'lawn', px, py)).toMatchObject({ lifted: 0, capped: 0, most: 0 });
    expect(placementEffect(state, 'plaza', 10, NEAR)).toMatchObject({ type: 'park', lift: { radius: placeableSpec('plaza').radius } });
  });
});
