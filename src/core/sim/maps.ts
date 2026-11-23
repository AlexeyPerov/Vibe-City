// Data of the proto-2 maps (GAME_DESIGN proto-2 §7, P2-11): per tile, what the parks, the four
// services and waste do there. Service maps have two views: `coverage` — what the allocation actually
// gave each building (served, no places left, out of reach, only stopped facilities in reach, no road),
// never a radius drawn as if everyone in it were served — and `result` — the indicator the service moves
// (crime, fire risk, education, health). Police and fire have no places since proto-3 P3-05, P3-06: their
// coverage view is the strength of their field on every tile it reaches. Built from the same derived data as the
// inspector and the month close; pure, never saved. The renderer turns cells and values into colours
// (overlay-modes.ts).

import { BALANCE } from '../config/balance.ts';
import { catalogSpec, serviceOfKind } from '../config/civic.ts';
import type { GameState } from '../state.ts';
import { isFieldService, isZoneKey, RoadType, ZoneType, zoneKeyOf, type ServiceKind } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import type { CoverageField } from './coverage-field.ts';
import { fieldOf, type DiagnosticsContext } from './diagnostics.ts';
import { isParkBuilding, parkField, parkShare } from './parks.ts';
import { facilityStatus } from './services.ts';

/** Maps of P2-11 in the order of the overlay buttons (after the first prototype's and density). */
export const MAP_KINDS = ['parks', 'police', 'fire', 'education', 'health', 'waste'] as const;
export type MapKind = (typeof MAP_KINDS)[number];

export function isMapKind(value: unknown): value is MapKind {
  return (MAP_KINDS as readonly unknown[]).includes(value);
}

export function isServiceMap(kind: MapKind): kind is ServiceKind {
  return kind === 'police' || kind === 'fire' || kind === 'education' || kind === 'health';
}

/** What a service map shows: the actual service of each building, or the indicator it moves. */
export type MapView = 'coverage' | 'result';
export const MAP_VIEWS: readonly MapView[] = ['coverage', 'result'];

/** Category of a tile on a map (`MapData.cells`). */
export const MapCell = {
  none: 0,
  /** Coverage: every unit the building needs is served. */
  served: 1,
  /** Coverage: in reach of a working facility, but its places went to nearer buildings (partly or not served). */
  over_capacity: 2,
  /** Coverage: no facility of the service within its radius. */
  out_of_range: 3,
  /** Coverage: only facilities that do not work reach it. */
  not_working: 4,
  /** Coverage: the building has no road to the highway. */
  no_road: 5,
  /** Coverage: needs nothing of this service, a working facility reaches it (the effect applies). */
  reached: 6,
  /** A facility of the map that works / does not work (stopped or being built). */
  facility: 7,
  facility_down: 8,
  /** Waste: a landfill tile (`values`: fill 0..100%). */
  landfill: 9,
  /** Waste: a building or pile at or below the harmless backlog. */
  clean: 10,
  /** A tile with a value on the map's scale. */
  value: 11,
} as const;
export type MapCell = (typeof MapCell)[keyof typeof MapCell];

export interface MapData {
  kind: MapKind;
  view: MapView;
  /** `MapCell` per tile. */
  cells: Uint8Array;
  /**
   * Per tile, for `value` cells: parks — the park term (desirability points); police and fire coverage —
   * the field's strength; crime and fire risk 0..100; education and health 0..100; waste — street units above the
   * harmless backlog. Landfill cells: fill %.
   */
  values: Float32Array;
}

const GAP_CELL = {
  none: MapCell.served,
  over_capacity: MapCell.over_capacity,
  out_of_range: MapCell.out_of_range,
  not_working: MapCell.not_working,
  no_road: MapCell.no_road,
} as const;

function stamp(state: GameState, data: MapData, b: Pick<Building, 'x' | 'y' | 'w' | 'h'>, cell: MapCell, value = 0): void {
  const { width } = state.world;
  for (let y = b.y; y < b.y + b.h; y++) {
    for (let x = b.x; x < b.x + b.w; x++) {
      const i = y * width + x;
      data.cells[i] = cell;
      data.values[i] = value;
    }
  }
}

/** Facilities of the map's own kinds: working or not (being built counts as not working). */
function stampFacilities(state: GameState, data: MapData, matches: (b: Building) => boolean): void {
  for (const b of state.buildings) {
    if (!matches(b)) continue;
    stamp(state, data, b, facilityStatus(state, b) === 'working' ? MapCell.facility : MapCell.facility_down);
  }
}

/** Police and fire coverage (P3-05, P3-06): the strength of the field on every tile it reaches, roads left untinted. */
function fieldCoverageMap(state: GameState, field: CoverageField, data: MapData): void {
  const { strength } = field;
  const { road } = state.world;
  for (let i = 0; i < strength.length; i++) {
    const s = strength[i] ?? 0;
    if (s <= 0 || road[i] !== RoadType.None) continue;
    data.cells[i] = MapCell.value;
    data.values[i] = s;
  }
}

function serviceMap(state: GameState, ctx: DiagnosticsContext, service: ServiceKind, data: MapData): void {
  if (data.view === 'coverage' && isFieldService(service)) {
    fieldCoverageMap(state, fieldOf(ctx, service), data);
  } else if (data.view === 'coverage' && !isFieldService(service)) {
    const a = ctx.services[service];
    for (const c of a.consumers) {
      const b = state.buildingIndex.get(c.id);
      if (b) stamp(state, data, b, GAP_CELL[c.gap]);
    }
    for (const id of a.reached) {
      const b = state.buildingIndex.get(id);
      if (b) stamp(state, data, b, MapCell.reached);
    }
  } else {
    for (const b of state.buildings) {
      if (b.state !== 'active' || !isZoneKey(b.kind)) continue;
      let value: number | null = null;
      if (service === 'police') value = ctx.risks.get(b.id)?.crime ?? null;
      else if (service === 'fire') value = ctx.risks.get(b.id)?.fireRisk ?? null;
      else if (b.kind === 'R') value = service === 'education' ? b.education : b.health;
      if (value !== null) stamp(state, data, b, MapCell.value, value);
    }
  }
  stampFacilities(state, data, (b) => serviceOfKind(b.kind) === service);
}

/** The parks term of every tile as desirability adds it: the park field times the tile zone's share. */
function parksMap(state: GameState, data: MapData): void {
  const field = parkField(state);
  const { zone, road } = state.world;
  if (field) {
    for (let i = 0; i < field.length; i++) {
      const lift = field[i] ?? 0;
      if (lift <= 0 || road[i] !== RoadType.None) continue;
      // Tiles without a zone use the R weights, as in fields.ts; landfill tiles too.
      const share = parkShare(zoneKeyOf(zone[i] ?? 0) ?? 'R');
      if (share <= 0) continue;
      data.cells[i] = MapCell.value;
      data.values[i] = lift * share;
    }
  }
  stampFacilities(state, data, isParkBuilding);
}

function wasteMap(state: GameState, data: MapData): void {
  const free = BALANCE.waste.street.freePerBuilding;
  const { width, zone } = state.world;
  const cap = BALANCE.waste.landfill.capacityPerTile;
  for (let i = 0; i < zone.length; i++) {
    if (zone[i] !== ZoneType.Landfill) continue;
    data.cells[i] = MapCell.landfill;
    data.values[i] = 0;
  }
  for (const cell of state.waste.landfill) data.values[cell.tile] = Math.min(100, (cell.stored / cap) * 100);
  for (const b of state.buildings) {
    if (!isZoneKey(b.kind)) continue;
    stamp(state, data, b, b.waste > free ? MapCell.value : MapCell.clean, Math.max(0, b.waste - free));
  }
  for (const p of state.waste.street) {
    if (data.cells[p.tile] === MapCell.value) continue; // a pile under a building's own backlog shows the larger
    stamp(state, data, { x: p.tile % width, y: Math.floor(p.tile / width), w: 1, h: 1 }, p.amount > free ? MapCell.value : MapCell.clean, Math.max(0, p.amount - free));
  }
  stampFacilities(state, data, (b) => catalogSpec(b.kind)?.role === 'waste');
}

/**
 * The map `kind` of the city now. Service maps need the allocation and the risks (`ctx`); `view` is
 * read only by them (the other maps have one view, reported as `result`).
 */
export function mapData(state: GameState, kind: MapKind, view: MapView, ctx: DiagnosticsContext | null): MapData {
  const size = state.world.width * state.world.height;
  const data: MapData = { kind, view: isServiceMap(kind) ? view : 'result', cells: new Uint8Array(size), values: new Float32Array(size) };
  if (isServiceMap(kind)) {
    if (!ctx) throw new Error(`mapData: the ${kind} map needs the service allocation`);
    serviceMap(state, ctx, kind, data);
  } else if (kind === 'parks') parksMap(state, data);
  else wasteMap(state, data);
  return data;
}
