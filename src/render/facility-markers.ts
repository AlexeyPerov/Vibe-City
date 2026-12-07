// Status markers over civic buildings (P2-08): a pin above every facility that does not work — no
// road, power or water, its department unfunded — or that works at its limit while people it reaches
// go short (facility-status.ts). One thin-instance host per marker kind; the pins keep a constant size
// on screen and draw over the city (like the overlays, D-42), so a marker is never hidden behind a
// tower. The layer also knows which waste-to-energy plants work: their stacks smoke (vfx.ts).
//
// Statuses follow world changes (buildings, roads, utilities on the `overlays` channel) and funding,
// which changes no tile: the layer compares the six funding levels every frame (cheap) instead of
// rebuilding anything. Overload needs a service allocation (~1 ms on 64×64, ~4 ms on 128×128, P2-04):
// it is recomputed at most every `OVERLOAD_INTERVAL_MS`, at once on a month close, a funding change or
// a load, from the session's allocation of the moment that the HUD shares (P2-13). Nothing here touches
// chunks: a funding change never rebuilds the city.
//
// Proto-3 (P3-12): the strike pin is one more marker kind; buildings left dark by a blackout carry a smaller
// badge (one more thin-instance host, `darkBuildings`), and the layer knows the stacks of every smoking
// building — thermal plants and waste-to-energy plants that work (`smokeSources`) — for vfx.ts.

import '@babylonjs/core/Meshes/thinInstanceMesh';
import { Constants } from '@babylonjs/core/Engines/constants';
import { Material } from '@babylonjs/core/Materials/material';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import type { WasteMassReport } from '../core/contracts.ts';
import type { SimEvent, WorldChange } from '../core/events.ts';
import { allocateServices, type CityServices } from '../core/sim/services.ts';
import type { GameState } from '../core/state.ts';
import { fundingKey } from '../core/sim/funding.ts';
import type { Building } from '../core/world/buildings.ts';
import type { TileRect } from '../core/types.ts';
import { serviceOfKind } from '../core/config/civic.ts';
import type { GameSession, Unsubscribe } from '../game/session.ts';
import { smokeStackTops } from '../procgen/buildings/index.ts';
import { billboardMatrix } from './discs.ts';
import {
  darkBuildings,
  facilityVisuals,
  utilityVisuals,
  MARKER_KINDS,
  overloadedServices,
  overloadedWastePlants,
  smokeSources,
  type FacilityVisual,
  type UtilityVisual,
  type MarkerKind,
  type SmokeKind,
} from './facility-status.ts';
import { BADGE_HEIGHT, darkBadgeMesh, MARKER_HEIGHT, markerMesh } from './marker-shapes.ts';
import { toMesh } from './mesh-convert.ts';
import { buildingFacing, placedPoint } from './chunks/buildings.ts';

/** On-screen height of a marker pin, CSS pixels. */
export const MARKER_PX = 30;
/** On-screen height of the dark badge of a building in a blackout: smaller than a pin, there may be hundreds. */
export const BADGE_PX = 16;
/** Gap between a building's top and its marker's tip, world units. */
const MARKER_GAP = 0.12;
/** Highest a pin's tip sits above the ground before the gap (stacks and towers reach 2–6). */
const MARKER_MAX_BASE = 1.5;
/** Shortest real time between two overload recomputations while the city grows. */
export const OVERLOAD_INTERVAL_MS = 500;
const INITIAL_CAPACITY = 16;

/** Where a smoking building's stack lets smoke out, in world coordinates; `kind` sets the plume (vfx.ts). */
export interface SmokeEmitter {
  id: number;
  x: number;
  y: number;
  z: number;
  kind: SmokeKind;
}

/** `diagnostics`: the session's allocation of the moment, shared with the HUD (P2-13); computed here without it. */
export type MarkerSource = Pick<GameSession, 'state' | 'onChange' | 'onEvents'> & Partial<Pick<GameSession, 'diagnostics'>>;

export interface FacilityMarkersOptions {
  /** Height of a building's mesh (the building layer's cache); a fixed guess without one. */
  heightOf?: (b: Building) => number;
  /** Height of the ground under a footprint (a building's base on terrain, P5-01); 0 without one. */
  baseOf?: (rect: TileRect) => number;
  /** Real-time clock of the overload throttle. */
  now?: () => number;
}

interface Host {
  mesh: Mesh;
  matrices: Float32Array;
  count: number;
}

/** Every funding level of the city (departments and buildings' own, P3-02). */
function fundingSignature(state: GameState): string {
  // Strikes change no tile either: a utility's strike pin (P4-06) follows them.
  const { strikes } = state.economy;
  return `${fundingKey(state)}|${strikes.power ? 1 : 0}${strikes.water ? 1 : 0}`;
}

export class FacilityMarkers {
  readonly #session: MarkerSource;
  readonly #heightOf: (b: Building) => number;
  readonly #baseOf: (rect: TileRect) => number;
  readonly #now: () => number;
  readonly #hosts: Record<MarkerKind, Host>;
  readonly #badges: Host;
  readonly #unsubscribe: Unsubscribe[];
  #visuals: FacilityVisual[] = [];
  #utilities: UtilityVisual[] = [];
  #dark: number[] = [];
  #emitters: SmokeEmitter[] = [];
  #overloaded = new Set<number>();
  #waste: WasteMassReport | null = null;
  #funding = '';
  #statusDirty = true;
  #overloadDirty = true;
  #overloadForced = true;
  #overloadAt = -Infinity;
  #scaleDirty = true;
  #worldPerPixel = 0.02;
  #state: GameState | null = null;

  constructor(scene: Scene, session: MarkerSource, options: FacilityMarkersOptions = {}) {
    this.#session = session;
    this.#heightOf = options.heightOf ?? (() => 1);
    this.#baseOf = options.baseOf ?? (() => 0);
    this.#now = options.now ?? (() => performance.now());
    const material = new StandardMaterial('facility-markers', scene);
    material.disableLighting = true;
    material.emissiveColor = Color3.White();
    material.diffuseColor = Color3.Black();
    material.specularColor = Color3.Black();
    material.backFaceCulling = false;
    material.transparencyMode = Material.MATERIAL_ALPHABLEND;
    material.disableDepthWrite = true;
    material.depthFunction = Constants.ALWAYS;
    this.#hosts = Object.fromEntries(
      MARKER_KINDS.map((kind) => [kind, this.#host(`marker-${kind}`, markerMesh(kind), material, scene)]),
    ) as Record<MarkerKind, Host>;
    this.#badges = this.#host('marker-dark', darkBadgeMesh(), material, scene);
    this.#unsubscribe = [session.onChange((c) => this.#onChange(c)), session.onEvents((e) => this.#onEvents(e))];
  }

  /** Civic buildings with status and marker, as last computed. */
  get visuals(): readonly FacilityVisual[] {
    return this.#visuals;
  }

  /** Plants and water buildings with a marker (P4-06), as last computed. */
  get utilities(): readonly UtilityVisual[] {
    return this.#utilities;
  }

  /** Stack tops of the buildings that smoke now: working thermal plants and waste-to-energy plants. */
  get emitters(): readonly SmokeEmitter[] {
    return this.#emitters;
  }

  /** Buildings left dark by a blackout, with a badge, in id order (P3-12). */
  get dark(): readonly number[] {
    return this.#dark;
  }

  /** Markers shown per kind, and the dark badges (debugging, e2e). */
  counts(): Record<MarkerKind | 'dark', number> {
    const out = Object.fromEntries(MARKER_KINDS.map((k) => [k, this.#hosts[k].count])) as Record<MarkerKind | 'dark', number>;
    out.dark = this.#badges.count;
    return out;
  }

  /** Keeps the pins `MARKER_PX` tall on screen; call when the zoom changes. */
  setWorldPerPixel(worldPerPixel: number): void {
    if (Math.abs(worldPerPixel - this.#worldPerPixel) < 1e-6) return;
    this.#worldPerPixel = worldPerPixel;
    this.#scaleDirty = true;
  }

  /** Recomputes what is stale and rewrites the instance buffers. Returns whether anything changed. */
  update(): boolean {
    const state = this.#session.state;
    if (state !== this.#state) {
      this.#state = state;
      this.#waste = null;
      this.#statusDirty = true;
      this.#overloadDirty = true;
      this.#overloadForced = true;
    }
    const funding = fundingSignature(state);
    if (funding !== this.#funding) {
      this.#funding = funding;
      this.#statusDirty = true;
      this.#overloadDirty = true;
      this.#overloadForced = true;
    }
    const now = this.#now();
    let changed = false;
    if (this.#overloadDirty && (this.#overloadForced || now - this.#overloadAt >= OVERLOAD_INTERVAL_MS)) {
      this.#overloaded = this.#computeOverloaded(state);
      this.#overloadDirty = false;
      this.#overloadForced = false;
      this.#overloadAt = now;
      this.#statusDirty = true;
    }
    if (this.#statusDirty) {
      this.#statusDirty = false;
      this.#visuals = facilityVisuals(state, this.#overloaded);
      this.#utilities = utilityVisuals(state);
      this.#dark = darkBuildings(state);
      this.#emitters = this.#smokeEmitters(state);
      changed = true;
    }
    if (changed || this.#scaleDirty) {
      this.#scaleDirty = false;
      this.#write(state);
    }
    return changed;
  }

  dispose(): void {
    for (const off of this.#unsubscribe) off();
    const first = this.#hosts[MARKER_KINDS[0]];
    first.mesh.material?.dispose();
    for (const kind of MARKER_KINDS) this.#hosts[kind].mesh.dispose(false, false);
    this.#badges.mesh.dispose(false, false);
  }

  /** A thin-instance host of one flat shape, drawn over the city like the overlays. */
  #host(name: string, shape: Parameters<typeof toMesh>[1], material: StandardMaterial, scene: Scene): Host {
    const mesh = toMesh(name, shape, scene);
    mesh.material = material;
    mesh.isPickable = false;
    // Over the overlays (alphaIndex 0), under the tool previews and the hover frame.
    mesh.alphaIndex = 10;
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.doNotSyncBoundingInfo = true;
    const matrices = new Float32Array(INITIAL_CAPACITY * 16);
    mesh.thinInstanceSetBuffer('matrix', matrices, 16, false);
    mesh.thinInstanceCount = 0;
    mesh.freezeWorldMatrix();
    mesh.setEnabled(false);
    return { mesh, matrices, count: 0 };
  }

  #computeOverloaded(state: GameState): Set<number> {
    // Several kinds share a service (proto-3): any building that provides one needs the allocation.
    const services = (): CityServices => this.#session.diagnostics?.().services ?? allocateServices(state);
    const out = state.buildings.some((b) => serviceOfKind(b.kind) !== null) ? overloadedServices(state, services()) : new Set<number>();
    for (const id of overloadedWastePlants(state, this.#waste)) out.add(id);
    return out;
  }

  #smokeEmitters(state: GameState): SmokeEmitter[] {
    const out: SmokeEmitter[] = [];
    for (const { id, kind } of smokeSources(state, this.#visuals)) {
      const b = state.buildingIndex.get(id);
      if (!b) continue;
      const turns = buildingFacing(state.world, b);
      for (const [lx, ly, lz] of smokeStackTops(kind, b.variant)) {
        const [x, z] = placedPoint(b.x, b.y, b.w, b.h, turns, lx, lz);
        out.push({ id: b.id, x, y: ly + this.#baseOf(b), z, kind });
      }
    }
    return out;
  }

  #write(state: GameState): void {
    const scale = (this.#worldPerPixel * MARKER_PX) / MARKER_HEIGHT;
    for (const kind of MARKER_KINDS) this.#hosts[kind].count = 0;
    for (const v of [...this.#visuals, ...this.#utilities]) {
      if (!v.marker) continue;
      const b = state.buildingIndex.get(v.id);
      if (!b) continue;
      const host = this.#grow(this.#hosts[v.marker]);
      // Over the building's body, not over a stack or a tower: the pins draw over everything anyway.
      const top = Math.min(this.#heightOf(b), MARKER_MAX_BASE) + MARKER_GAP + this.#baseOf(b);
      billboardMatrix(host.matrices, host.count * 16, b.x + b.w / 2, top, b.y + b.h / 2, scale);
      host.count++;
    }
    // Dark badges sit just over the building's body, smaller than the pins; a building never has both (civic ones
    // have no badge).
    const badges = this.#badges;
    badges.count = 0;
    const badgeScale = (this.#worldPerPixel * BADGE_PX) / BADGE_HEIGHT;
    for (const id of this.#dark) {
      const b = state.buildingIndex.get(id);
      if (!b) continue;
      const host = this.#grow(badges);
      const top = Math.min(this.#heightOf(b), MARKER_MAX_BASE) + MARKER_GAP + this.#baseOf(b);
      billboardMatrix(host.matrices, host.count * 16, b.x + b.w / 2, top, b.y + b.h / 2, badgeScale);
      host.count++;
    }
    for (const host of [...MARKER_KINDS.map((kind) => this.#hosts[kind]), badges]) {
      host.mesh.thinInstanceCount = host.count;
      if (host.count > 0) host.mesh.thinInstanceBufferUpdated('matrix');
      host.mesh.setEnabled(host.count > 0);
    }
  }

  /** Doubles a host's buffer when it is full. */
  #grow(host: Host): Host {
    if ((host.count + 1) * 16 <= host.matrices.length) return host;
    const grown = new Float32Array(host.matrices.length * 2);
    grown.set(host.matrices);
    host.matrices = grown;
    host.mesh.thinInstanceSetBuffer('matrix', grown, 16, false);
    return host;
  }

  #onChange(change: WorldChange): void {
    if (change.full) {
      this.#statusDirty = true;
      this.#overloadDirty = true;
      this.#overloadForced = true;
      this.#waste = null;
      return;
    }
    const { tiles } = change.dirty;
    const touched =
      change.buildingsAdded.length > 0 ||
      change.buildingsRemoved.length > 0 ||
      change.buildingsChanged.length > 0 ||
      tiles.buildings.size > 0 ||
      tiles.roads.size > 0 ||
      tiles.overlays.size > 0;
    if (!touched) return;
    this.#statusDirty = true;
    this.#overloadDirty = true;
  }

  #onEvents(events: SimEvent[]): void {
    for (const e of events) {
      if (e.kind === 'wasteReport') {
        this.#waste = e.report;
        this.#overloadDirty = true;
        this.#overloadForced = true;
      } else if (e.kind === 'monthStarted') {
        this.#overloadDirty = true;
        this.#overloadForced = true;
      }
    }
  }
}
