import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Scene } from '@babylonjs/core/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { placeableSpec } from '../core/config/civic.ts';
import { createWorldChange, fullWorldChange, type SimEvent, type WorldChange } from '../core/events.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, wire } from '../core/rules/test-helpers.ts';
import { recomputeUtilities } from '../core/sim/utilities.ts';
import { PowerCode } from '../core/world/world.ts';
import type { GameState } from '../core/state.ts';
import type { CivicKind } from '../core/types.ts';
import { meshBounds, triangleCount } from '../procgen/mesh-data.ts';
import { FacilityMarkers, OVERLOAD_INTERVAL_MS } from './facility-markers.ts';
import { MARKER_KINDS } from './facility-status.ts';
import { MIN_STATE_DISTANCE, VISIONS, visionDistance } from './color-vision.ts';
import { BADGE_COLORS, BADGE_HEIGHT, darkBadgeMesh, GLYPH_COLORS, MARKER_COLORS, MARKER_HEIGHT, markerMesh } from './marker-shapes.ts';

const ROW = HIGHWAY_ROW + 1;

function poweredTown(): GameState {
  const state = blankGame();
  stampBuilding(state, { kind: 'coal_plant', x: 28, y: HIGHWAY_ROW - 4, w: 4, h: 4 });
  stampBuilding(state, { kind: 'water_pump', x: 26, y: HIGHWAY_ROW - 1 });
  recomputeUtilities(state);
  return state;
}

function civic(state: GameState, kind: CivicKind, x: number, y: number): number {
  const { w, h } = placeableSpec(kind);
  const id = stampBuilding(state, { kind, x, y, w, h }).id;
  recomputeUtilities(state);
  return id;
}

describe('marker shapes', () => {
  it('a small flat pin per kind: tip at the origin, its own body colour', () => {
    for (const kind of MARKER_KINDS) {
      const m = markerMesh(kind);
      expect(triangleCount(m), kind).toBeLessThanOrEqual(40);
      const { min, max } = meshBounds(m);
      expect(min[2]).toBe(0);
      expect(max[2]).toBe(0);
      expect(min[1]).toBeGreaterThan(-0.1);
      expect(max[1]).toBeLessThanOrEqual(MARKER_HEIGHT);
      expect(max[1]).toBeGreaterThan(MARKER_HEIGHT - 0.15);
      expect(m.indices.every((i) => i < m.positions.length / 3)).toBe(true);
    }
    expect(MARKER_COLORS.unfunded).not.toEqual(MARKER_COLORS.no_power);
    expect(MARKER_COLORS.overloaded).not.toEqual(MARKER_COLORS.no_power);
  });

  it('the dark badge: round, no tip, smaller than a pin, its bottom at the origin (P3-12)', () => {
    const m = darkBadgeMesh();
    expect(triangleCount(m)).toBeLessThanOrEqual(30);
    const { min, max } = meshBounds(m);
    // An octagon: its flat sides fall a little short of the circle it is drawn in.
    expect(min[1]).toBeGreaterThanOrEqual(0);
    expect(min[1]).toBeLessThan(0.1);
    expect(max[1]).toBeLessThanOrEqual(BADGE_HEIGHT);
    expect(max[1]).toBeGreaterThan(BADGE_HEIGHT - 0.1);
    expect(max[0] - min[0]).toBeCloseTo(BADGE_HEIGHT, 0);
    expect(BADGE_HEIGHT).toBeLessThan(MARKER_HEIGHT);
  });

  it('colour vision (P2-D59, P3-12): bodies of different meanings apart, every glyph apart from its body, for everyone', () => {
    // The three missing needs share red on purpose (their glyphs tell them apart); every other meaning has its own body.
    const bodies: [string, readonly [number, number, number]][] = [
      ['need', MARKER_COLORS.no_power],
      ['unfunded', MARKER_COLORS.unfunded],
      ['strike', MARKER_COLORS.strike],
      ['overloaded', MARKER_COLORS.overloaded],
      ['worn', MARKER_COLORS.worn],
      ['polluted', MARKER_COLORS.polluted],
      ['pipe_broken', MARKER_COLORS.pipe_broken],
      ['dark', BADGE_COLORS.body],
    ];
    const failures: string[] = [];
    for (const vision of VISIONS) {
      for (let i = 0; i < bodies.length; i++) {
        for (let j = i + 1; j < bodies.length; j++) {
          const d = visionDistance(bodies[i]![1], bodies[j]![1], vision);
          if (d < MIN_STATE_DISTANCE) failures.push(`${bodies[i]![0]}/${bodies[j]![0]} ${vision}: ${d.toFixed(1)}`);
        }
      }
      for (const kind of MARKER_KINDS) {
        const d = visionDistance(MARKER_COLORS[kind], GLYPH_COLORS[kind], vision);
        if (d < MIN_STATE_DISTANCE) failures.push(`${kind} glyph ${vision}: ${d.toFixed(1)}`);
      }
      const glyph = visionDistance(BADGE_COLORS.body, BADGE_COLORS.glyph, vision);
      if (glyph < MIN_STATE_DISTANCE) failures.push(`dark glyph ${vision}: ${glyph.toFixed(1)}`);
    }
    expect(failures).toEqual([]);
  });
});

describe('FacilityMarkers', () => {
  let engine: NullEngine | null = null;
  afterEach(() => {
    engine?.dispose();
    engine = null;
  });

  function setup(state: GameState) {
    engine = new NullEngine();
    const scene = new Scene(engine);
    const changes = new Set<(c: WorldChange) => void>();
    const events = new Set<(e: SimEvent[]) => void>();
    let clock = 0;
    const session = {
      state,
      onChange(cb: (c: WorldChange) => void) {
        changes.add(cb);
        return () => changes.delete(cb);
      },
      onEvents(cb: (e: SimEvent[]) => void) {
        events.add(cb);
        return () => events.delete(cb);
      },
    };
    const markers = new FacilityMarkers(scene, session, { heightOf: () => 1, now: () => clock });
    return {
      markers,
      emit(c: WorldChange, e: SimEvent[] = []) {
        for (const cb of changes) cb(c);
        if (e.length > 0) for (const cb of events) cb(e);
      },
      advance(ms: number) {
        clock += ms;
      },
    };
  }

  it('shows a pin over a facility that does not work and follows funding without any world change', () => {
    const state = poweredTown();
    civic(state, 'primary_school', 2, ROW);
    civic(state, 'clinic', 10, 20);
    const { markers } = setup(state);
    expect(markers.update()).toBe(true);
    expect(markers.counts()).toMatchObject({ no_road: 1, unfunded: 0 });
    expect(markers.update()).toBe(false);

    // setFunding changes no tile: the markers notice it themselves.
    expect(run(state, { type: 'setFunding', department: 'education', level: 0 }).ctx.changes.dirty.tiles.buildings.size).toBe(0);
    expect(markers.update()).toBe(true);
    expect(markers.counts()).toMatchObject({ no_road: 1, unfunded: 1 });
    markers.dispose();
  });

  it('recomputes overload at most every interval while the city grows, at once on a month close', () => {
    const state = poweredTown();
    const school = civic(state, 'primary_school', 2, ROW);
    // P5-02: stage-6 blocks of 2×3 (210 residents each, about 38 pupils).
    for (const x of [4, 6, 8, 10, 12, 14, 16]) stampBuilding(state, { kind: 'R', x, y: ROW, w: 2, h: 3, stage: 6 });
    wire(state); // P4-01: lines from the plant to the school and the houses
    // Its staff at 50 % (buses at 100 %, P3-07): 250 places for ~270 pupils.
    const halfStaff = () => run(state, { type: 'setBuildingFunding', id: school, funding: 50 });
    halfStaff();
    const { markers, emit, advance } = setup(state);
    markers.update();
    expect(markers.counts().overloaded).toBe(1);

    // Back to full funding is a forced recompute: the school copes.
    run(state, { type: 'setFunding', department: 'education', level: 100 });
    markers.update();
    expect(markers.counts().overloaded).toBe(0);

    // More houses: throttled until the interval has passed or a month closes.
    for (const x of [18, 20, 22, 24]) stampBuilding(state, { kind: 'R', x, y: ROW, w: 2, h: 2, stage: 3 });
    recomputeUtilities(state);
    halfStaff();
    markers.update();
    expect(markers.counts().overloaded).toBe(1);
    run(state, { type: 'setFunding', department: 'education', level: 100 });
    markers.update();
    const change = createWorldChange();
    change.buildingsChanged.push(state.buildings.at(-1)!.id);
    emit(change);
    advance(OVERLOAD_INTERVAL_MS / 2);
    markers.update();
    emit(createWorldChange(), [{ kind: 'monthStarted', tick: 30 }]);
    markers.update();
    expect(markers.counts().overloaded).toBe(markers.visuals.filter((v) => v.marker === 'overloaded').length);
    markers.dispose();
  });

  it('knows where working waste-to-energy plants smoke and forgets everything on a new game', () => {
    const state = poweredTown();
    const id = civic(state, 'waste_to_energy', 6, ROW);
    const { markers, emit } = setup(state);
    markers.update();
    // The coal plant of the town smokes too (P3-12).
    expect(markers.emitters.map((e) => e.kind)).toEqual(['coal_plant', 'waste_to_energy']);
    const e = markers.emitters.find((m) => m.kind === 'waste_to_energy')!;
    expect(e.id).toBe(id);
    expect(e.y).toBeGreaterThan(3);
    // The stack stands inside the 4×4 footprint at (6, ROW), turned with the building.
    expect(e.x).toBeGreaterThanOrEqual(6);
    expect(e.x).toBeLessThanOrEqual(10);
    expect(e.z).toBeGreaterThanOrEqual(ROW);
    expect(e.z).toBeLessThanOrEqual(ROW + 4);
    run(state, { type: 'setFunding', department: 'waste', level: 0 });
    markers.update();
    expect(markers.emitters.map((m) => m.kind)).toEqual(['coal_plant']);
    emit(fullWorldChange());
    markers.update();
    expect(markers.visuals).toHaveLength(1);
    markers.dispose();
  });

  it('thermal plants smoke from every stack while they feed the network; a stopped one and a wind turbine do not (P3-12)', () => {
    const state = blankGame();
    const gas = stampBuilding(state, { kind: 'gas_plant', x: 20, y: HIGHWAY_ROW - 4, w: 4, h: 4 });
    const oil = stampBuilding(state, { kind: 'oil_plant', x: 14, y: HIGHWAY_ROW - 4, w: 4, h: 4 });
    stampBuilding(state, { kind: 'wind_turbine', x: 10, y: HIGHWAY_ROW - 1, w: 2, h: 1 });
    recomputeUtilities(state);
    const { markers, emit } = setup(state);
    markers.update();
    expect(markers.emitters.map((e) => [e.id, e.kind])).toEqual([
      [gas.id, 'gas_plant'],
      [gas.id, 'gas_plant'],
      [oil.id, 'oil_plant'],
    ]);
    for (const e of markers.emitters) {
      const b = e.id === gas.id ? gas : oil;
      expect(e.x).toBeGreaterThanOrEqual(b.x);
      expect(e.x).toBeLessThanOrEqual(b.x + 4);
      expect(e.y).toBeGreaterThan(2.4);
    }
    // At 0 % the oil plant gives nothing: no smoke.
    run(state, { type: 'setBuildingFunding', id: oil.id, funding: 0 });
    recomputeUtilities(state);
    emit(fullWorldChange());
    markers.update();
    expect(markers.emitters.map((e) => e.kind)).toEqual(['gas_plant', 'gas_plant']);
    markers.dispose();
  });

  it('a striking department: a strike pin over its working buildings, none over a stopped one (P3-12)', () => {
    const state = poweredTown();
    const station = civic(state, 'police_station', 4, ROW);
    const post = civic(state, 'police_post', 10, ROW);
    civic(state, 'fire_station', 14, ROW);
    const { markers } = setup(state);
    markers.update();
    expect(markers.counts().strike).toBe(0);
    state.economy.strikes.police = { untilTick: state.tick + 300 };
    run(state, { type: 'setBuildingFunding', id: post, funding: 0 });
    markers.update();
    expect(markers.counts().strike).toBe(1);
    expect(markers.visuals.find((v) => v.id === station)).toMatchObject({ marker: 'strike', striking: true });
    expect(markers.visuals.find((v) => v.id === post)).toMatchObject({ marker: 'unfunded', striking: false });
    markers.dispose();
  });

  it('a rolling blackout: a dark badge over every building left without power, none over civic ones (P3-12)', () => {
    const state = blankGame();
    // A wind turbine (200 MWh) for 20 stage-7 towers of 29 MWh (P5-02): short, some towers dark, not all.
    stampBuilding(state, { kind: 'wind_turbine', x: 2, y: HIGHWAY_ROW - 1, w: 2, h: 1 });
    for (let k = 0; k < 10; k++) {
      stampBuilding(state, { kind: 'R', x: 2 + 2 * k, y: HIGHWAY_ROW + 1, w: 2, h: 2, stage: 7 });
      stampBuilding(state, { kind: 'R', x: 2 + 2 * k, y: HIGHWAY_ROW - 3, w: 2, h: 2, stage: 7 });
    }
    civic(state, 'clinic', 24, HIGHWAY_ROW + 1);
    recomputeUtilities(state);
    const { markers, emit } = setup(state);
    markers.update();
    const dark = markers.dark;
    expect(dark.length).toBeGreaterThan(0);
    expect(dark.length).toBeLessThan(20);
    expect(markers.counts().dark).toBe(dark.length);
    for (const id of dark) {
      const b = state.buildingIndex.get(id)!;
      expect(b.kind).toBe('R');
      expect(state.world.power[b.y * state.world.width + b.x]).toBe(PowerCode.Short);
    }
    // More supply in the same grid ends the blackout: no badge left (P4-01: next to the towers, not 5 tiles off).
    stampBuilding(state, { kind: 'coal_plant', x: 22, y: HIGHWAY_ROW - 4, w: 4, h: 4 });
    recomputeUtilities(state);
    emit(fullWorldChange());
    markers.update();
    expect(markers.dark).toEqual([]);
    expect(markers.counts().dark).toBe(0);
    markers.dispose();
  });
});
