// The coverage field of police and fire (GAME_DESIGN proto-3 §10–§11, ARCHITECTURE proto-3 §3, P3-05):
// strength per tile, no places. Every finished station of the service gives its catalog strength at the
// centre of its footprint, falling linearly to its edge strength at its radius (Euclidean, tile centres)
// and nothing beyond; the fields of all stations add up (BALANCE §18, §21). Its own funding (the
// `coverage` curve, AP-17) and its department's strike scale strength, edge and radius alike; a station
// without a road connected to the highway within the access radius works at the service's `noRoad` factor
// (police 1, fire 0.8: `BALANCE.coverage`). A station funded at 0 % or still being built gives nothing.
//
// Derived, never saved (ARCHITECTURE proto-3 §2). The field of a city is kept per state and service and
// rebuilt only when its stations change — a building, its funding, a strike or road access (`coverageField`
// compares the list of sources), not every tick. Readers ask the strength of a tile or the mean of a
// footprint; a preview adds a hypothetical station to the field of the moment (`plannedSource`, `withStations`). The
// service decides what the strength does: police suppresses crime (social.ts), fire (P3-06) puts out
// fires. Pure: no RNG, no DOM, the same city gives the same field.

import { BALANCE } from '../config/balance.ts';
import { kindsOf, placeableSpec } from '../config/civic.ts';
import type { GameState } from '../state.ts';
import type { PlaceableKind, ServiceKind } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { fundingEffect, fundingOf, strikeFactor } from './funding.ts';
import { hasRoadAccess } from './growth-rules.ts';

/** Services with a strength and an edge strength in the catalog: police and fire. */
export type CoverageService = Extract<ServiceKind, 'police' | 'fire'>;
export const COVERAGE_SERVICES: readonly CoverageService[] = ['police', 'fire'];

export function isCoverageService(value: unknown): value is CoverageService {
  return value === 'police' || value === 'fire';
}

/** One station of a field: where its centre is and what it gives now. */
export interface CoverageSource {
  /** Building id (for a preview: the id the next building would get). */
  id: number;
  /** Centre of the footprint in tile units: `x + w / 2`, `y + h / 2` (tile (x, y) has its centre at x + 0.5). */
  cx: number;
  cy: number;
  /** Strength at the centre and at the radius, and the radius in tiles, with funding, strike and road applied. */
  strength: number;
  edge: number;
  radius: number;
}

/** The strength of one service on every tile of the map. */
export interface CoverageField {
  readonly service: CoverageService;
  readonly width: number;
  readonly height: number;
  /** Strength per tile, row-major; 0 where no station reaches. */
  readonly strength: Float64Array;
  /** The stations it sums, in id order. */
  readonly sources: readonly CoverageSource[];
}

type Rect = Pick<Building, 'x' | 'y' | 'w' | 'h'>;

/**
 * What a station of `kind` works at, as a factor of its catalog strength and radius (GAME_DESIGN §3, §10):
 * the funding curve at `funding`, times the strike factor of its department (`strike`, 1 or 0.2), times the
 * service's `noRoad` factor when it has no road access.
 */
export function stationFactor(kind: PlaceableKind, funding: number, strike: number, road: boolean): number {
  const spec = placeableSpec(kind);
  if (!isCoverageService(spec.service)) throw new TypeError(`stationFactor: a ${kind} gives no coverage field`);
  const noRoad = road ? 1 : BALANCE.coverage.noRoad[spec.service];
  return fundingEffect(kind, funding) * strike * noRoad;
}

/**
 * The source of a station of `kind` on `rect` at `factor` (`stationFactor`): the catalog strength, edge
 * and radius times the factor. `null` when it gives nothing (factor 0).
 */
export function coverageSource(kind: PlaceableKind, rect: Rect, factor: number, id: number): CoverageSource | null {
  const spec = placeableSpec(kind);
  if (!isCoverageService(spec.service)) throw new TypeError(`coverageSource: a ${kind} gives no coverage field`);
  if (!(factor > 0) || spec.radius <= 0) return null;
  return {
    id,
    cx: rect.x + rect.w / 2,
    cy: rect.y + rect.h / 2,
    strength: spec.strength * factor,
    edge: spec.strengthEdge * factor,
    radius: spec.radius * factor,
  };
}

/**
 * Strength of one source on tile (x, y): linear from `strength` at the centre to `edge` at `radius`
 * (Euclidean distance between the centre and the tile's centre), 0 beyond it.
 */
export function sourceStrengthAt(s: CoverageSource, x: number, y: number): number {
  const dx = x + 0.5 - s.cx;
  const dy = y + 0.5 - s.cy;
  const d2 = dx * dx + dy * dy;
  if (d2 > s.radius * s.radius) return 0;
  return s.strength - ((s.strength - s.edge) * Math.sqrt(d2)) / s.radius;
}

/** The tiles a source (or any circle around a footprint centre) may reach, clipped to the map: inclusive column and row ranges. */
export function sourceBox(s: Pick<CoverageSource, 'cx' | 'cy' | 'radius'>, width: number, height: number): { x0: number; y0: number; x1: number; y1: number } {
  return {
    x0: Math.max(0, Math.ceil(s.cx - s.radius - 0.5)),
    y0: Math.max(0, Math.ceil(s.cy - s.radius - 0.5)),
    x1: Math.min(width - 1, Math.floor(s.cx + s.radius - 0.5)),
    y1: Math.min(height - 1, Math.floor(s.cy + s.radius - 0.5)),
  };
}

/** Adds the strength of `s` to every tile it reaches of a `width × height` grid. */
export function stampSource(strength: Float64Array, width: number, height: number, s: CoverageSource): void {
  const box = sourceBox(s, width, height);
  const r2 = s.radius * s.radius;
  const fall = (s.strength - s.edge) / s.radius;
  for (let y = box.y0; y <= box.y1; y++) {
    const dy = y + 0.5 - s.cy;
    const dy2 = dy * dy;
    const row = y * width;
    for (let x = box.x0; x <= box.x1; x++) {
      const dx = x + 0.5 - s.cx;
      const d2 = dx * dx + dy2;
      if (d2 > r2) continue;
      strength[row + x]! += s.strength - fall * Math.sqrt(d2);
    }
  }
}

/** The field of `sources` (summed in their order) on a `width × height` map. */
export function buildField(service: CoverageService, width: number, height: number, sources: readonly CoverageSource[]): CoverageField {
  const strength = new Float64Array(width * height);
  for (const s of sources) stampSource(strength, width, height, s);
  return { service, width, height, strength, sources };
}

/**
 * The stations of `service` in the city now, in id order: every finished building of its kinds with
 * funding above 0 % (`fundingOf`), at its `stationFactor` — funding curve, strike, road access. Buildings
 * being built and abandoned ones give nothing. Power and water are not needed (BALANCE §21).
 */
export function coverageSources(state: GameState, service: CoverageService): CoverageSource[] {
  const kinds = new Set<string>(kindsOf(service));
  const strike = strikeFactor(state, service);
  const needsRoad = BALANCE.coverage.noRoad[service] !== 1;
  const out: CoverageSource[] = [];
  for (const b of state.buildings) {
    if (b.state !== 'active' || !kinds.has(b.kind)) continue;
    const kind = b.kind as PlaceableKind;
    const road = needsRoad ? hasRoadAccess(state, b) : true;
    const source = coverageSource(kind, b, stationFactor(kind, fundingOf(state, b), strike, road), b.id);
    if (source) out.push(source);
  }
  return out;
}

/** What a cached field was built from: the map size and every source's numbers. */
function sourcesKey(width: number, height: number, sources: readonly CoverageSource[]): string {
  let key = `${width}x${height}`;
  for (const s of sources) key += `|${s.id},${s.cx},${s.cy},${s.strength},${s.edge},${s.radius}`;
  return key;
}

/** Fields already built, per state and service, with what they were built from. */
const cache = new WeakMap<GameState, Map<CoverageService, { key: string; field: CoverageField }>>();

/**
 * The coverage field of `service` in the city now. Kept per state: rebuilt only when the stations changed
 * (a station built, finished, demolished or abandoned, its funding, a strike, its road access) or the map
 * did; otherwise the field of the last call is returned (its arrays must not be written).
 */
export function coverageField(state: GameState, service: CoverageService): CoverageField {
  const { width, height } = state.world;
  const sources = coverageSources(state, service);
  const key = sourcesKey(width, height, sources);
  let byService = cache.get(state);
  const known = byService?.get(service);
  if (known && known.key === key) return known.field;
  const field = buildField(service, width, height, sources);
  if (!byService) cache.set(state, (byService = new Map()));
  byService.set(service, { key, field });
  return field;
}

/** Strength on tile (x, y); 0 off the map. */
export function strengthAt(field: CoverageField, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= field.width || y >= field.height) return 0;
  return field.strength[y * field.width + x] ?? 0;
}

/** Mean strength over the tiles of a footprint (what a building gets). */
export function footprintStrength(field: CoverageField, rect: Rect): number {
  let sum = 0;
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    for (let x = rect.x; x < rect.x + rect.w; x++) sum += strengthAt(field, x, y);
  }
  return sum / (rect.w * rect.h);
}

/** A station that does not stand yet: kind, top-left tile and the funding it would start with. */
export interface PlannedStation {
  kind: PlaceableKind;
  x: number;
  y: number;
  funding: number;
}

/**
 * The source a planned station would be if it stood finished now: its funding curve, the strike of its
 * department today and its road access at the spot. `null` when it would give nothing (0 % funding).
 */
export function plannedSource(state: GameState, station: PlannedStation): CoverageSource | null {
  const spec = placeableSpec(station.kind);
  if (!isCoverageService(spec.service)) throw new TypeError(`plannedSource: a ${station.kind} gives no coverage field`);
  const rect = { x: station.x, y: station.y, w: spec.w, h: spec.h };
  const road = BALANCE.coverage.noRoad[spec.service] === 1 || hasRoadAccess(state, rect);
  const factor = stationFactor(station.kind, station.funding, strikeFactor(state, spec.service), road);
  return coverageSource(station.kind, rect, factor, state.nextBuildingId);
}

/**
 * The field of `service` with `extra` stations added to the field of the moment (the preview of a new
 * station, P3-05): a copy, the cached field stays as it is.
 */
export function withStations(state: GameState, service: CoverageService, extra: readonly CoverageSource[]): CoverageField {
  const base = coverageField(state, service);
  if (extra.length === 0) return base;
  const strength = new Float64Array(base.strength);
  for (const s of extra) stampSource(strength, base.width, base.height, s);
  return { service, width: base.width, height: base.height, strength, sources: [...base.sources, ...extra] };
}
