// window.__city — debug and test hook (ARCHITECTURE §10).
// Everything it returns is plain JSON-friendly data (copies), never live objects.

import { hashState } from '../core/hash.ts';
import type { AdaptationState, CityOptions, FundingLevels } from '../core/state.ts';
import type { RngState } from '../core/rng.ts';
import { adaptationMonthsLeft, adaptationScale } from '../core/sim/adaptation.ts';
import { getDevelopmentBlockers, type Blocker } from '../core/sim/blockers.ts';
import { desirabilityTermsAt, type DesirabilityTerms } from '../core/sim/fields.ts';
import { firesAllowed } from '../core/sim/incidents.ts';
import { shortageFactor } from '../core/sim/social-field.ts';
import { totalStoredMass, type WasteStore } from '../core/world/waste-store.ts';
import type { Command, CommandOf, ValidationResult } from '../core/rules/commands.ts';
import type { Building } from '../core/world/buildings.ts';
import { getBuildingAt } from '../core/world/buildings.ts';
import { idx, inBounds, LAYER_NAMES, type LayerName } from '../core/world/world.ts';
import type { TileCoord } from '../core/types.ts';
import type { SaveMeta } from '../persistence/slots.ts';
import { isOverlayMode, type MapView, type OverlayMode } from '../render/overlay-modes.ts';
import type { OverlayStats } from '../render/overlays.ts';
import type { PerfStats } from '../render/perf.ts';
import { isGraphicsQuality, type GraphicsQuality, type GraphicsSettings } from '../render/quality.ts';
import type { Renderer } from '../render/renderer.ts';
import type { GameInput } from './input.ts';
import { isSpeed, type Speed } from './loop.ts';
import type { SaveManager } from './saves.ts';
import type { GameSession } from './session.ts';
import { isToolId, type ToolController, type ToolId, type ToolPreview } from './tools/index.ts';
import { buildUiSnapshot, type UiBridge, type UiSnapshot } from './ui-bridge.ts';

/** `__city.getSnapshot()`: the HUD's snapshot, built fresh (T13), with the budget and services data (P2-10). */
export type DebugSnapshot = UiSnapshot;

/** Camera and helper state (e2e checks of camera moves, hover, grid and overlay). */
export interface ViewInfo {
  /** Tiles across the screen height. */
  zoom: number;
  minZoom: number;
  maxZoom: number;
  /** Map point at the screen centre. */
  target: { x: number; y: number };
  /** Tile highlighted under the cursor (top-left of the frame; `null` for tools that draw a footprint instead). */
  hover: TileCoord | null;
  /** Map tile under the mouse pointer as the input last saw it, whatever the tool draws (e2e aiming, T17). */
  pointer: TileCoord | null;
  grid: boolean;
  perfOverlay: boolean;
  shadows: boolean;
  /** Graphics settings (T18): quality level, tilt-shift asked for and whether it is drawn. */
  quality: GraphicsQuality;
  tiltShift: boolean;
  tiltShiftActive: boolean;
  /** Data overlay mode and its recolouring timings (T15). */
  overlay: OverlayStats;
}

/** `__city.setCamera()`: where the screen centre is on the map and how far the view is zoomed out. */
export interface CameraSpec {
  x?: number;
  y?: number;
  zoom?: number;
}

export type TileInfo = { x: number; y: number } & Record<LayerName, number> & { buildingInfo: Building | null };

/** `__city.getSim()`: the proto-2 state of the simulation that the HUD snapshot does not show (P2-06). */
export interface SimInfo {
  tick: number;
  options: CityOptions;
  /**
   * Fires are on at the next close (option on, no adaptation running); their chance also follows the
   * population ramp, `shortageFactor` (0 below 1 000 residents, P2-D56).
   */
  firesAllowed: boolean;
  /** The incident RNG stream (four uint32): moves only when a fire is drawn. */
  incidentRng: RngState;
  adaptation: AdaptationState | null;
  adaptationScale: number;
  adaptationMonthsLeft: number;
  /** Share of service shortage penalties now: population ramp × adaptation. */
  shortageFactor: number;
  funding: FundingLevels;
  waste: WasteStore & { stored: number; backlog: number };
}

export interface CityDebugApi {
  getSnapshot(): DebugSnapshot;
  /** All layers of a tile plus its building; `null` outside the map. */
  getTile(x: number, y: number): TileInfo | null;
  /** Why tile (x, y) does not develop — the inspector's reasons (T15); empty: it does. */
  getBlockers(x: number, y: number): Blocker[];
  /** Proto-2 simulation state: options, incident RNG, adaptation, funding, waste (P2-06). */
  getSim(): SimInfo;
  /** Every term of the tile's desirability for the current world (the layer keeps the last recompute); `null` outside. */
  getDesirability(x: number, y: number): DesirabilityTerms | null;
  dispatch(cmd: Command): ValidationResult;
  /**
   * Debug-only `debugSpawnBuilding` (T12): any building on free tiles, e.g.
   * `debugSpawn({ kind: 'R', x: 3, y: 4, level: 2 })`. Never used by the main e2e scenario or the autoplayer.
   */
  debugSpawn(spec: Omit<CommandOf<'debugSpawnBuilding'>, 'type'>): ValidationResult;
  step(ticks?: number): DebugSnapshot;
  setSpeed(speed: Speed): void;
  hash(): string;
  /** Centre of a tile in canvas CSS pixels (aim the mouse in e2e tests). Needs the renderer. */
  tileToScreen(x: number, y: number): { x: number; y: number };
  /** Tile under a canvas CSS-pixel position, `null` off the map. Needs the renderer. */
  screenToTile(px: number, py: number): TileCoord | null;
  /** Frame and simulation timings, draw calls, meshes. Needs the renderer. */
  perf(): PerfStats;
  view(): ViewInfo;
  /**
   * Puts the camera at a fixed view: zoom (tiles across the screen height, clamped to the limits) and
   * the map point at the screen centre (clamped to the map). Omitted fields stay. Screenshots (T18).
   */
  setCamera(camera: CameraSpec): ViewInfo;
  /** Changes graphics settings like the HUD menu (kept in localStorage). Needs the renderer. T18. */
  setGraphics(patch: Partial<GraphicsSettings>): ViewInfo;
  /**
   * Shows a data overlay like the HUD buttons and the O key ('none' hides it); `view` switches the
   * service maps between actual coverage and the indicator like the legend (P2-11). Needs the renderer.
   */
  setOverlay(mode: OverlayMode, view?: MapView): void;
  /** Switches the tool like its hotkey ('road', 'zone-r', …). Needs the renderer. */
  selectTool(id: ToolId): void;
  /** The current tool preview (command, validation, green/amber/red tiles), `null` when there is none. */
  getPreview(): ToolPreview | null;
  /** Saves the current game to slot `name` (`[a-z0-9_-]{1,64}`; `autosave` is the autosave slot). T14. */
  save(name: string): Promise<void>;
  /**
   * Loads slot `name` or `fixture:<name>` (fixtures/saves/<name>.json) into the game; like Load in the
   * dialog, a current city with unsaved progress is kept as a previous city first (P2-D57). T14.
   */
  load(name: string): Promise<void>;
  /** Saves of the current store: autosave first, then previous cities (P2-D57), then the others, newest first. T14. */
  listSaves(): Promise<SaveMeta[]>;
  /** Deletes slot `name`. T14. */
  removeSave(name: string): Promise<void>;
}

/** Render-side parts of the API; absent when there is no WebGL2 (or in Node). */
export interface DebugViews {
  renderer: Renderer;
  input: GameInput;
  tools: ToolController;
}

declare global {
  interface Window {
    __city?: CityDebugApi;
    /** Raw objects for poking around in devtools (unstable, debug builds only). */
    __cityDev?: { session: GameSession; saves?: SaveManager; bridge?: UiBridge } & Partial<DebugViews>;
  }
}

/** Deep copy of plain JSON data (never hand out live state objects). */
function copyJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function createDebugApi(
  session: GameSession,
  views: DebugViews | null = null,
  bridge: UiBridge | null = null,
  saves: SaveManager | null = null,
): CityDebugApi {
  const needViews = (): DebugViews => {
    if (!views) throw new Error('__city: the renderer is not running (WebGL2 unavailable?)');
    return views;
  };
  const needSaves = (): SaveManager => {
    if (!saves) throw new Error('__city: saves are not available on this page');
    return saves;
  };
  const renderer = (): Renderer => needViews().renderer;

  // Fresh, with the data of the management windows (P2-10) and the city summary (P2-11), open or not.
  const getSnapshot = (): DebugSnapshot =>
    buildUiSnapshot(session, views?.tools.tool ?? null, bridge?.notifications ?? [], views?.renderer.overlays.mode ?? 'none', {
      budget: true,
      services: true,
      issues: true,
      wasteReport: bridge?.lastWasteReport ?? null,
      overlayView: views?.renderer.overlays.view ?? 'coverage',
    });

  const view = (): ViewInfo => {
    const r = renderer();
    const hover = r.hover.rect;
    const pointer = needViews().input.hover;
    return {
      zoom: r.camera.zoom,
      minZoom: r.camera.minZoom,
      maxZoom: r.camera.maxZoom,
      target: r.camera.target,
      hover: hover ? { x: hover.x, y: hover.y } : null,
      pointer: pointer ? { x: pointer.x, y: pointer.y } : null,
      grid: r.grid.visible,
      perfOverlay: r.perf.visible,
      shadows: r.lighting.shadowsEnabled,
      quality: r.graphics.quality,
      tiltShift: r.graphics.settings.tiltShift,
      tiltShiftActive: r.graphics.tiltShiftActive,
      overlay: r.overlays.stats,
    };
  };

  return {
    getSnapshot,
    getTile(x, y) {
      const { world } = session.state;
      if (!inBounds(world, x, y)) return null;
      const i = idx(world, x, y);
      const layers = Object.fromEntries(LAYER_NAMES.map((name) => [name, world[name][i] ?? 0]));
      const building = getBuildingAt(session.state, x, y);
      return { x, y, ...(layers as Record<LayerName, number>), buildingInfo: building ? { ...building } : null };
    },
    getBlockers: (x, y) => copyJson(getDevelopmentBlockers(session.state, x, y)),
    getSim() {
      const { state } = session;
      let backlog = 0;
      for (const b of state.buildings) backlog += b.waste;
      return copyJson({
        tick: state.tick,
        options: state.options,
        firesAllowed: firesAllowed(state),
        incidentRng: state.incidents.rng,
        adaptation: state.adaptation,
        adaptationScale: adaptationScale(state),
        adaptationMonthsLeft: adaptationMonthsLeft(state),
        shortageFactor: shortageFactor(state),
        funding: state.economy.funding,
        waste: { ...state.waste, stored: totalStoredMass(state.buildings, state.waste), backlog },
      });
    },
    getDesirability(x, y) {
      if (!inBounds(session.state.world, x, y)) return null;
      return copyJson(desirabilityTermsAt(session.state, x, y));
    },
    dispatch: (cmd) => session.dispatch(cmd),
    debugSpawn: (spec) => session.dispatch({ ...spec, type: 'debugSpawnBuilding' }),
    step(ticks = 1) {
      session.step(ticks);
      return getSnapshot();
    },
    setSpeed(speed) {
      if (!isSpeed(speed)) throw new RangeError(`Speed must be 0..3, got ${String(speed)}`);
      session.setSpeed(speed);
    },
    hash: () => hashState(session.state),
    tileToScreen: (x, y) => renderer().tileToScreen(x, y),
    screenToTile: (px, py) => renderer().screenToTile(px, py),
    perf: () => renderer().perf.stats(),
    view,
    setCamera({ x, y, zoom }) {
      const camera = renderer().camera;
      if (zoom !== undefined) camera.setZoom(zoom);
      const target = camera.target;
      if (x !== undefined || y !== undefined) camera.focus(x ?? target.x, y ?? target.y);
      return view();
    },
    setGraphics(patch) {
      if (patch.quality !== undefined && !isGraphicsQuality(patch.quality)) {
        throw new RangeError(`Quality must be low or high, got ${String(patch.quality)}`);
      }
      renderer().graphics.set(patch);
      return view();
    },
    setOverlay(mode, view) {
      if (!isOverlayMode(mode)) throw new RangeError(`Unknown overlay: ${String(mode)}`);
      if (view !== undefined && view !== 'coverage' && view !== 'result') throw new RangeError(`Unknown map view: ${String(view)}`);
      if (view) renderer().overlays.setView(view);
      renderer().overlays.setMode(mode);
    },
    selectTool(id) {
      if (!isToolId(id)) throw new RangeError(`Unknown tool: ${String(id)}`);
      needViews().tools.select(id);
    },
    getPreview() {
      const preview = needViews().tools.state.preview;
      return preview ? copyJson(preview) : null;
    },
    async save(name) {
      await needSaves().save(name);
    },
    load: async (name) => {
      await needSaves().load(name);
    },
    listSaves: () => needSaves().list(),
    removeSave: (name) => needSaves().remove(name),
  };
}

export function installDebugApi(
  session: GameSession,
  views: DebugViews | null = null,
  bridge: UiBridge | null = null,
  saves: SaveManager | null = null,
): CityDebugApi {
  const api = createDebugApi(session, views, bridge, saves);
  window.__city = api;
  window.__cityDev = { session, ...views, ...(saves ? { saves } : {}), ...(bridge ? { bridge } : {}) };
  return api;
}
