// window.__city — debug and test hook (ARCHITECTURE §10). T13 and T14 add the remaining methods.
// Everything it returns is plain JSON-friendly data (copies), never live objects.

import { hashState } from '../core/hash.ts';
import type { Command, CommandOf, ValidationResult } from '../core/rules/commands.ts';
import { dateOf, formatDate, type GameDate } from '../core/sim/clock.ts';
import type { CityStats, MonthReport, PerZone } from '../core/state.ts';
import type { Building } from '../core/world/buildings.ts';
import { getBuildingAt } from '../core/world/buildings.ts';
import { idx, inBounds, LAYER_NAMES, type LayerName } from '../core/world/world.ts';
import type { TileCoord } from '../core/types.ts';
import type { PerfStats } from '../render/perf.ts';
import type { Renderer } from '../render/renderer.ts';
import type { GameInput } from './input.ts';
import { isSpeed, type Speed } from './loop.ts';
import type { GameSession } from './session.ts';
import { isToolId, type ToolController, type ToolId, type ToolPreview } from './tools/index.ts';

export interface DebugSnapshot {
  name: string;
  seed: number;
  tick: number;
  date: GameDate;
  dateLabel: string;
  speed: Speed;
  funds: number;
  /** Residents of active R buildings (refreshed monthly, like the rest of `stats`). */
  population: number;
  /** Jobs of active C and I buildings. */
  jobs: number;
  /** Full city stats: workforce, employment, buildings by stage, power and water. */
  stats: CityStats;
  /** −100..100. */
  demand: PerZone<number>;
  /** Rates set by the player (income). */
  taxRates: PerZone<number>;
  /** Rates catching up with `taxRates` (demand). */
  effectiveTaxRates: PerZone<number>;
  /** Budget of the last closed month, `null` before the first one. */
  lastMonth: MonthReport | null;
  deficitStreak: number;
  pendingCommands: number;
  /** Active tool; `null` without the renderer. */
  tool: ToolId | null;
  /** Tile picked with the inspect tool. */
  selectedTile: TileCoord | null;
}

/** Camera and helper state (e2e checks of camera moves, hover, grid and overlay). */
export interface ViewInfo {
  /** Tiles across the screen height. */
  zoom: number;
  minZoom: number;
  maxZoom: number;
  /** Map point at the screen centre. */
  target: { x: number; y: number };
  /** Tile highlighted under the cursor (top-left of the frame). */
  hover: TileCoord | null;
  grid: boolean;
  perfOverlay: boolean;
  shadows: boolean;
}

export type TileInfo = { x: number; y: number } & Record<LayerName, number> & { buildingInfo: Building | null };

export interface CityDebugApi {
  getSnapshot(): DebugSnapshot;
  /** All layers of a tile plus its building; `null` outside the map. */
  getTile(x: number, y: number): TileInfo | null;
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
  /** Switches the tool like its hotkey ('road', 'zone-r', …). Needs the renderer. */
  selectTool(id: ToolId): void;
  /** The current tool preview (command, validation, green/red tiles), `null` when there is none. */
  getPreview(): ToolPreview | null;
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
    __cityDev?: { session: GameSession } & Partial<DebugViews>;
  }
}

/** Deep copy of plain JSON data (never hand out live state objects). */
function copyJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function createDebugApi(session: GameSession, views: DebugViews | null = null): CityDebugApi {
  const needViews = (): DebugViews => {
    if (!views) throw new Error('__city: the renderer is not running (WebGL2 unavailable?)');
    return views;
  };
  const renderer = (): Renderer => needViews().renderer;

  const getSnapshot = (): DebugSnapshot => {
    const { state } = session;
    const { economy, stats } = state;
    return {
      name: state.meta.name,
      seed: state.meta.seed,
      tick: state.tick,
      date: dateOf(state.tick),
      dateLabel: formatDate(state.tick),
      speed: session.speed,
      funds: economy.funds,
      population: stats.population,
      jobs: stats.jobsC + stats.jobsI,
      stats: copyJson(stats),
      demand: { ...economy.demand },
      taxRates: { ...economy.taxRates },
      effectiveTaxRates: { ...economy.effectiveTaxRates },
      lastMonth: economy.lastMonth ? copyJson(economy.lastMonth) : null,
      deficitStreak: economy.deficitStreak,
      pendingCommands: session.pendingCommands.length,
      tool: views?.tools.tool ?? null,
      selectedTile: session.selectedTile ? { ...session.selectedTile } : null,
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
    view() {
      const r = renderer();
      const hover = r.hover.rect;
      return {
        zoom: r.camera.zoom,
        minZoom: r.camera.minZoom,
        maxZoom: r.camera.maxZoom,
        target: r.camera.target,
        hover: hover ? { x: hover.x, y: hover.y } : null,
        grid: r.grid.visible,
        perfOverlay: r.perf.visible,
        shadows: r.lighting.shadowsEnabled,
      };
    },
    selectTool(id) {
      if (!isToolId(id)) throw new RangeError(`Unknown tool: ${String(id)}`);
      needViews().tools.select(id);
    },
    getPreview() {
      const preview = needViews().tools.state.preview;
      return preview ? copyJson(preview) : null;
    },
  };
}

export function installDebugApi(session: GameSession, views: DebugViews | null = null): CityDebugApi {
  const api = createDebugApi(session, views);
  window.__city = api;
  window.__cityDev = { session, ...views };
  return api;
}
