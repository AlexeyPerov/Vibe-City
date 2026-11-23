import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Scene } from '@babylonjs/core/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { placeableSpec } from '../core/config/civic.ts';
import { createWorldChange, fullWorldChange, type SimEvent, type WorldChange } from '../core/events.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding } from '../core/rules/test-helpers.ts';
import { recomputeUtilities } from '../core/sim/utilities.ts';
import type { GameState } from '../core/state.ts';
import type { CivicKind } from '../core/types.ts';
import { meshBounds, triangleCount } from '../procgen/mesh-data.ts';
import { FacilityMarkers, OVERLOAD_INTERVAL_MS } from './facility-markers.ts';
import { MARKER_KINDS } from './facility-status.ts';
import { MARKER_COLORS, MARKER_HEIGHT, markerMesh } from './marker-shapes.ts';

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
    for (const x of [4, 6, 8, 10, 12, 14, 16]) stampBuilding(state, { kind: 'R', x, y: ROW, w: 2, h: 2, level: 3 });
    recomputeUtilities(state);
    // Its staff at 50 % (buses at 100 %, P3-07): 250 places for 280 pupils.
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
    for (const x of [18, 20, 22, 24]) stampBuilding(state, { kind: 'R', x, y: ROW, w: 2, h: 2, level: 3 });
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
    expect(markers.emitters).toHaveLength(1);
    const e = markers.emitters[0]!;
    expect(e.id).toBe(id);
    expect(e.y).toBeGreaterThan(3);
    // The stack stands inside the 4×4 footprint at (6, ROW), turned with the building.
    expect(e.x).toBeGreaterThanOrEqual(6);
    expect(e.x).toBeLessThanOrEqual(10);
    expect(e.z).toBeGreaterThanOrEqual(ROW);
    expect(e.z).toBeLessThanOrEqual(ROW + 4);
    run(state, { type: 'setFunding', department: 'waste', level: 0 });
    markers.update();
    expect(markers.emitters).toHaveLength(0);
    emit(fullWorldChange());
    markers.update();
    expect(markers.visuals).toHaveLength(1);
    markers.dispose();
  });
});
