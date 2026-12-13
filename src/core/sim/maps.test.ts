import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { blankGame, HIGHWAY_ROW, stampBuilding } from '../rules/test-helpers.ts';
import { ALLOCATED_SERVICES, isZoneKey, RoadType } from '../types.ts';
import { applyDepartmentFunding } from '../rules/cmd-finance.ts';
import { diagnosticsContext } from './diagnostics.ts';
import { troubleTown } from './diagnostics-fixtures.ts';
import { desirabilityTermsAt } from './fields.ts';
import { lot } from './growth-fixtures.ts';
import { inHotspot } from './fires.ts';
import { MAP_KINDS, MAP_VIEWS, MapCell, mapData, mapViewsOf, viewOf } from './maps.ts';
import { allocateServices } from './services.ts';
import { cityRisks } from './social.ts';

const GAP_CELL = { none: MapCell.served, over_capacity: MapCell.over_capacity, out_of_range: MapCell.out_of_range, not_working: MapCell.not_working, no_road: MapCell.no_road };

describe('mapData (P2-11)', () => {
  it('coverage: every consumer by what the allocation gave it, never by radius alone', () => {
    const { state, hospital, police, near } = troubleTown();
    // Blocks of flats by the clinic (stage 6, 35 residents, AP-47: 4 patients each) — more patients than its places.
    for (const b of near) b.stage = 6;
    const ctx = diagnosticsContext(state);
    const all = allocateServices(state);
    for (const service of ALLOCATED_SERVICES) {
      const data = mapData(state, service, 'coverage', ctx);
      for (const c of all[service].consumers) {
        const b = state.buildingIndex.get(c.id)!;
        expect(data.cells[b.y * state.world.width + b.x], `${service} ${b.id}`).toBe(GAP_CELL[c.gap]);
      }
    }
    // Houses next to the clinic but short of places are not "served": the radius covers them.
    const data = mapData(state, 'health', 'coverage', ctx);
    const cells = [...data.cells];
    // 50 places (10 % staff funding) for 20 blocks of 4 patients: 12 served, 8 short of places.
    expect(cells.filter((c) => c === MapCell.over_capacity).length).toBe(8);
    expect(cells.filter((c) => c === MapCell.served).length).toBe(12);
    // The clinic itself works; the unfunded police station is stopped and its field empty.
    expect(data.cells[hospital.y * state.world.width + hospital.x]).toBe(MapCell.facility);
    const police0 = mapData(state, 'police', 'coverage', ctx);
    expect(police0.cells[police.y * state.world.width + police.x]).toBe(MapCell.facility_down);
    expect([...police0.cells].filter((c) => c === MapCell.value)).toEqual([]);
    // The school is unfunded (it would work without a road, P3-07): shown as stopped on its map.
    const school = mapData(state, 'education', 'coverage', ctx);
    expect(school.cells[20 * state.world.width + 24]).toBe(MapCell.facility_down);
  });

  it('police coverage (P3-05): the strength of the field on every tile it reaches, roads left out', () => {
    const { state, police } = troubleTown();
    applyDepartmentFunding(state, 'police', 100);
    const ctx = diagnosticsContext(state);
    const data = mapData(state, 'police', 'coverage', ctx);
    const { width, road } = state.world;
    let values = 0;
    for (let i = 0; i < data.cells.length; i++) {
      const s = ctx.police.strength[i]!;
      if (data.cells[i] === MapCell.facility) continue;
      if (s > 0 && road[i] === RoadType.None) {
        expect(data.cells[i]).toBe(MapCell.value);
        expect(data.values[i]).toBeCloseTo(s, 3);
        values += 1;
      } else expect(data.cells[i]).toBe(MapCell.none);
    }
    expect(values).toBeGreaterThan(500);
    expect(data.cells[police.y * width + police.x]).toBe(MapCell.facility);
  });

  it('result: crime and fire risk of R/C/I, education and health of homes, from the same risks and records', () => {
    const { state } = troubleTown();
    const ctx = diagnosticsContext(state);
    const risks = new Map(cityRisks(state).map((r) => [r.id, r]));
    const crime = mapData(state, 'police', 'result', ctx);
    const fire = mapData(state, 'fire', 'result', ctx);
    const health = mapData(state, 'health', 'result', ctx);
    for (const b of state.buildings) {
      if (!isZoneKey(b.kind)) continue;
      const i = b.y * state.world.width + b.x;
      expect(crime.cells[i]).toBe(MapCell.value);
      expect(crime.values[i]).toBe(risks.get(b.id)!.crime);
      expect(fire.values[i]).toBe(risks.get(b.id)!.fireRisk);
      expect(health.values[i]).toBe(b.health);
    }
  });

  it('parks: the parks term desirability adds; waste: units over the harmless backlog and landfill fill', () => {
    const state = blankGame();
    const park = stampBuilding(state, { kind: 'park', x: 10, y: HIGHWAY_ROW + 1 });
    lot(state, 12, HIGHWAY_ROW + 2);
    lot(state, 13, HIGHWAY_ROW + 2, { kind: 'C' });
    const data = mapData(state, 'parks', 'result', null);
    for (const x of [12, 13]) {
      const i = (HIGHWAY_ROW + 2) * state.world.width + x;
      expect(data.cells[i]).toBe(MapCell.value);
      expect(data.values[i]).toBeCloseTo(desirabilityTermsAt(state, x, HIGHWAY_ROW + 2).parks, 5);
    }
    expect(data.cells[park.y * state.world.width + park.x]).toBe(MapCell.facility);

    const town = troubleTown();
    const waste = mapData(town.state, 'waste', 'result', null);
    const free = BALANCE.waste.street.freePerBuilding;
    for (const b of [...town.near, ...town.far]) {
      const i = b.y * town.state.world.width + b.x;
      expect(waste.cells[i]).toBe(b.waste > free ? MapCell.value : MapCell.clean);
      expect(waste.values[i]).toBe(Math.max(0, b.waste - free));
    }
    for (const tile of town.landfillTiles) {
      expect(waste.cells[tile]).toBe(MapCell.landfill);
      expect(waste.values[tile]).toBe(100);
    }
  });

  it('fire hazard (P3-12): flammability of every finished building on 0..255, hotspot discs marked hot', () => {
    const state = blankGame();
    stampBuilding(state, { kind: 'coal_plant', x: 28, y: HIGHWAY_ROW - 4, w: 4, h: 4 });
    // 50 factories without water (flammability 80 × 1.25 = 100, over the threshold 54): one hotspot.
    for (let k = 0; k < 50; k++) stampBuilding(state, { kind: 'I', x: 6 + (k % 10), y: HIGHWAY_ROW + 2 + Math.floor(k / 10) });
    const site = stampBuilding(state, { kind: 'R', x: 20, y: HIGHWAY_ROW + 2, state: 'construction' });
    const ctx = diagnosticsContext(state);
    expect(ctx.hazard.hotspots).toHaveLength(1);
    const data = mapData(state, 'fire', 'hazard', ctx);
    expect(data.view).toBe('hazard');
    const { width } = state.world;
    for (const b of state.buildings) {
      const i = b.y * width + b.x;
      if (b.id === site.id) {
        expect(data.cells[i]).not.toBe(MapCell.value);
        continue;
      }
      expect(data.cells[i], `${b.kind} ${b.id}`).toBe(MapCell.value);
      expect(data.values[i]).toBe(ctx.hazard.flammability.get(b.id));
    }
    const h = ctx.hazard.hotspots[0]!;
    let inside = 0;
    for (let i = 0; i < data.cells.length; i++) {
      const x = i % width;
      const y = (i - x) / width;
      const within = inHotspot(h, { x, y, w: 1, h: 1 });
      expect(data.hot![i], `${x},${y}`).toBe(within ? 1 : 0);
      if (within) inside++;
      if (within && state.world.building[i] === 0) {
        expect(data.cells[i]).toBe(MapCell.hotspot);
        expect(data.values[i]).toBe(Math.round(h.chance * 100));
      }
    }
    expect(inside).toBeGreaterThan(150); // the disc of radius 8 (197 tiles, fires.ts), clipped by the map edge
    // Without hotspots there is no `hot` layer.
    expect(mapData(blankGame(), 'fire', 'hazard', diagnosticsContext(blankGame())).hot).toBeUndefined();
  });

  it('views: fire has coverage, hazard and result; the other services two; a view a map lacks falls back to coverage', () => {
    expect(mapViewsOf('fire')).toEqual(MAP_VIEWS);
    expect(mapViewsOf('police')).toEqual(['coverage', 'result']);
    expect(mapViewsOf('parks')).toEqual(['result']);
    expect(viewOf('police', 'hazard')).toBe('coverage');
    expect(viewOf('fire', 'hazard')).toBe('hazard');
    expect(viewOf('waste', 'coverage')).toBe('result');
    const { state } = troubleTown();
    expect(mapData(state, 'police', 'hazard', diagnosticsContext(state)).view).toBe('coverage');
  });

  it('every map is a pure function of the state; service maps need the allocation', () => {
    const { state } = troubleTown();
    const ctx = diagnosticsContext(state);
    for (const kind of MAP_KINDS) {
      const a = mapData(state, kind, 'coverage', ctx);
      const b = mapData(state, kind, 'coverage', diagnosticsContext(state));
      expect([...a.cells]).toEqual([...b.cells]);
      expect([...a.values]).toEqual([...b.values]);
    }
    expect(() => mapData(state, 'police', 'coverage', null)).toThrow();
  });
});
