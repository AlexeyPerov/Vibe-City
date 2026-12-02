// Data of the proto-2 maps (GAME_DESIGN proto-2 §7, P2-11): per tile, what the parks, the four
// services and waste do there. Service maps have two views: `coverage` — what the allocation actually
// gave each building (served, no places left, out of reach, only stopped facilities in reach, no road),
// never a radius drawn as if everyone in it were served — and `result` — the indicator the service moves
// (crime, fire risk, education, health). Police and fire have no places since proto-3 P3-05, P3-06: their
// coverage view is the strength of their field on every tile it reaches. The fire map has a third view (proto-3
// P3-12), `hazard`: the flammability of every finished building on the SC4 scale 0–255 and the discs of the
// hotspots (`fireHazard`). Built from the same derived data as the inspector and the month close; pure, never
// saved. The renderer turns cells and values into colours (overlay-modes.ts).

import { BALANCE } from '../config/balance.ts';
import { catalogSpec, serviceOfKind } from '../config/civic.ts';
import type { GameState } from '../state.ts';
import { isFieldService, isZoneKey, RoadType, ZoneType, zoneKeyOf, type ServiceKind } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import type { CoverageField } from './coverage-field.ts';
import { fieldOf, type DiagnosticsContext } from './diagnostics.ts';
import { inHotspot } from './fires.ts';
import { isParkBuilding, parkFields, parkTermOf, parkZoneOf } from './parks.ts';
import { facilityStatus } from './services.ts';
import { producerSupply } from './resources.ts';
import { pumpPolluted, treatmentWorks, waterPollutionField } from './water-pollution.ts';

/**
 * Maps drawn from derived data of the whole city: those of P2-11 in the order of the overlay buttons (after the first
 * prototype's and density), and water pollution (P4-04), whose button stands next to the air's.
 */
export const MAP_KINDS = ['parks', 'police', 'fire', 'education', 'health', 'waste', 'water_pollution'] as const;
export type MapKind = (typeof MAP_KINDS)[number];

export function isMapKind(value: unknown): value is MapKind {
  return (MAP_KINDS as readonly unknown[]).includes(value);
}

export function isServiceMap(kind: MapKind): kind is ServiceKind {
  return kind === 'police' || kind === 'fire' || kind === 'education' || kind === 'health';
}

/**
 * What a service map shows: the actual service of each building, the indicator it moves, or — the fire map only
 * (P3-12) — the hazard it fights: flammability and hotspots.
 */
export type MapView = 'coverage' | 'hazard' | 'result';
export const MAP_VIEWS: readonly MapView[] = ['coverage', 'hazard', 'result'];

export function isMapView(value: unknown): value is MapView {
  return (MAP_VIEWS as readonly unknown[]).includes(value);
}

/** The views map `kind` offers, in the order of the legend's buttons: fire has three, the other services two, the rest one. */
export function mapViewsOf(kind: MapKind): readonly MapView[] {
  if (kind === 'fire') return MAP_VIEWS;
  return isServiceMap(kind) ? ['coverage', 'result'] : ['result'];
}

/**
 * The view map `kind` shows when `view` is chosen: the view is one choice for every service map (the legend and the
 * `O` key keep it), so a view a map does not have falls back to its coverage (hazard on the police map).
 */
export function viewOf(kind: MapKind, view: MapView): MapView {
  const views = mapViewsOf(kind);
  return views.includes(view) ? view : views[0]!;
}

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
  /** Fire hazard: a tile inside a hotspot's disc without a building of its own (`values`: the hotspot's fire chance, %). */
  hotspot: 12,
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
   * harmless backlog; fire hazard — flammability 0..255 (`hotspot` cells: the hotspot's fire chance, %); water
   * pollution — the signed SC4 value (negative: cleaned). Landfill cells: fill %.
   */
  values: Float32Array;
  /** Fire hazard only: 1 on every tile inside a hotspot's disc (buildings in it included), else 0. */
  hot?: Uint8Array;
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

/**
 * Fire hazard (P3-12): every finished building with its flammability on the SC4 scale (street backlog, water and
 * ordinances included, as the month's fires read it), then the discs of the hotspots — every tile within the hotspot
 * radius of a centre is marked `hot`; tiles there without a building show the hotspot's fire chance.
 */
function hazardMap(state: GameState, ctx: DiagnosticsContext, data: MapData): void {
  const { width, height } = state.world;
  for (const b of state.buildings) {
    const f = ctx.hazard.flammability.get(b.id);
    if (f !== undefined) stamp(state, data, b, MapCell.value, f);
  }
  if (ctx.hazard.hotspots.length === 0) return;
  const hot = new Uint8Array(width * height);
  const r = Math.ceil(BALANCE.fire.hotspot.radius);
  for (const h of ctx.hazard.hotspots) {
    for (let y = Math.max(0, h.y - r); y <= Math.min(height - 1, h.y + r); y++) {
      for (let x = Math.max(0, h.x - r); x <= Math.min(width - 1, h.x + r); x++) {
        if (!inHotspot(h, { x, y, w: 1, h: 1 })) continue;
        const i = y * width + x;
        hot[i] = 1;
        if (data.cells[i] !== MapCell.none) continue;
        data.cells[i] = MapCell.hotspot;
        data.values[i] = Math.round(h.chance * 100);
      }
    }
  }
  data.hot = hot;
}

function serviceMap(state: GameState, ctx: DiagnosticsContext, service: ServiceKind, data: MapData): void {
  if (data.view === 'hazard' && service === 'fire') {
    hazardMap(state, ctx, data);
  } else if (data.view === 'coverage' && isFieldService(service)) {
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

/** The parks term of every tile as desirability adds it: the Res sum on R, the Com sum on C (capped, funded), none on I. */
function parksMap(state: GameState, data: MapData): void {
  const fields = parkFields(state);
  const { zone, road } = state.world;
  if (fields) {
    for (let i = 0; i < zone.length; i++) {
      if (road[i] !== RoadType.None) continue;
      // Tiles without a zone use the R weights, as in fields.ts; landfill tiles too.
      const lift = parkTermOf(fields, parkZoneOf(zone[i] ?? 0), i);
      if (lift <= 0) continue;
      data.cells[i] = MapCell.value;
      data.values[i] = lift;
    }
  }
  stampFacilities(state, data, isParkBuilding);
}

function wasteMap(state: GameState, data: MapData): void {
  const free = BALANCE.waste.street.freePerBuilding;
  const { width, zone } = state.world;
  const cap = BALANCE.sanitation.landfill.capacityPerTile;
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
 * Water pollution (P4-04): the signed field on every tile where it is a unit or more either way, then the water
 * pumps and towers (working, or stopped — polluted water among the reasons) and the treatment plants (cleaning or not).
 */
function waterPollutionMap(state: GameState, data: MapData): void {
  const field = waterPollutionField(state);
  for (let i = 0; i < field.length; i++) {
    const v = field[i] ?? 0;
    if (Math.abs(v) < 0.5) continue;
    data.cells[i] = MapCell.value;
    data.values[i] = v;
  }
  const { width } = state.world;
  for (const b of state.buildings) {
    if (catalogSpec(b.kind)?.role !== 'water') continue;
    const works =
      b.kind === 'water_treatment'
        ? treatmentWorks(state, b)
        : b.state === 'active' && !pumpPolluted(field, width, b) && state.world.power[b.y * width + b.x] === 1 && producerSupply(state, b, 'water') > 0;
    stamp(state, data, b, works ? MapCell.facility : MapCell.facility_down);
  }
}

/**
 * The map `kind` of the city now. Service maps need the allocation and the risks (`ctx`); `view` is
 * read only by them (`viewOf`: a view the map lacks falls back to coverage; the other maps have one view,
 * reported as `result`).
 */
export function mapData(state: GameState, kind: MapKind, view: MapView, ctx: DiagnosticsContext | null): MapData {
  const size = state.world.width * state.world.height;
  const data: MapData = { kind, view: viewOf(kind, view), cells: new Uint8Array(size), values: new Float32Array(size) };
  if (isServiceMap(kind)) {
    if (!ctx) throw new Error(`mapData: the ${kind} map needs the service allocation`);
    serviceMap(state, ctx, kind, data);
  } else if (kind === 'parks') parksMap(state, data);
  else if (kind === 'water_pollution') waterPollutionMap(state, data);
  else wasteMap(state, data);
  return data;
}
