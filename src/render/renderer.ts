// Renderer facade (ARCHITECTURE §7): engine, camera, light, chunked ground, buildings and waste, decor,
// growth effects, fire and smoke, facility markers, data overlays, helpers and the frame loop. Each
// frame: before-frame hooks (input) → session.advance(dt) → chunk rebuilds within the budget → overlay
// recolouring → facility markers → decor tile updates → effects → shadow fit → scene.render() → perf.
//
// Extension points for later tasks:
// - `chunks.addLayer(layer)` — chunked geometry: ground (chunks/ground.ts, T11), buildings (chunks/buildings.ts, T12);
// - `onBeforeFrame(cb)` — per-frame work before the simulation step (input, tool previews T04);
// - `grid.setForced(on)`, `hover.show(rect)` — build tools (T04);
// - `scene`, `lighting.shadows` — extra meshes (decor thin instances, previews);
// - `overlays.setMode(mode)` — data overlays (T15);
// - `graphics.set({ quality, tiltShift })` — graphics settings of this browser (T18).

import type { Engine } from '@babylonjs/core/Engines/engine';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Scene } from '@babylonjs/core/scene';
import type { TileCoord, TileRect } from '../core/types.ts';
import type { World } from '../core/world/world.ts';
import type { GameSession, Unsubscribe } from '../game/session.ts';
import { BackdropLayer, FOREST_TOP } from './backdrop-layer.ts';
import { IsoCamera } from './camera.ts';
import { ChunkManager } from './chunks/chunk-manager.ts';
import { BuildingLayer } from './chunks/buildings.ts';
import { groundLayer } from './chunks/ground.ts';
import { NetworkLayer } from './chunks/networks.ts';
import { WasteLayer } from './chunks/waste.ts';
import { DecorLayer } from './decor.ts';
import { GrowthEffects } from './effects.ts';
import { createEngine } from './engine.ts';
import { FacilityMarkers } from './facility-markers.ts';
import { GridOverlay } from './grid.ts';
import { HoverHighlight } from './hover.ts';
import { createLighting, MAX_CASTER_HEIGHT, type Lighting } from './lighting.ts';
import { vertexColorMaterial } from './materials.ts';
import { OverlayLayer } from './overlays.ts';
import { UndergroundLayer } from './underground.ts';
import { replacePackedColors } from './mesh-convert.ts';
import { PerfMonitor } from './perf.ts';
import { GraphicsControl } from './post.ts';
import type { GraphicsSettings, SettingsStorage } from './quality.ts';
import { screenToTile, tileToScreen, type ScreenPoint } from './picking.ts';
import { footprintBase, terrainOf, type TerrainSampler } from './terrain/height-sampler.ts';
import { setSceneTerrain } from './terrain/helper-quads.ts';
import { CityVfx } from './vfx.ts';

/** Opacity factor of the zoning view against the density map (P2-08): readable, lighter. */
const ZONING_ALPHA = 0.7;

/** Chunk rebuild budget per frame (ARCHITECTURE §7). */
export const CHUNK_BUDGET_MS = 4;
/** Longest frame step handed to before-frame hooks (after a stall or a hidden tab). */
const MAX_HOOK_DT_MS = 100;

export interface RendererOptions {
  /** Graphics settings at start (default: `high`, no tilt-shift). */
  graphics?: GraphicsSettings;
  /** Where graphics settings changed in the game are kept (default: nowhere). */
  graphicsStorage?: SettingsStorage | null;
  /** Perf overlay visible at start (default false; F3 toggles). */
  perfOverlay?: boolean;
}

export interface Renderer {
  readonly engine: Engine;
  readonly scene: Scene;
  readonly camera: IsoCamera;
  readonly lighting: Lighting;
  readonly chunks: ChunkManager;
  /** Building chunk layer: mesh cache, last drawn footprints (T12). */
  readonly buildings: BuildingLayer;
  /** Trees and street lamps as thin instances (T12). */
  readonly decor: DecorLayer;
  /** Dust and sparkles on growth (T12). */
  readonly effects: GrowthEffects;
  readonly hover: HoverHighlight;
  readonly grid: GridOverlay;
  /** Data overlays: access, power, water, pollution, desirability (T15), density (P2-08). */
  readonly overlays: OverlayLayer;
  /** Pipes and water buildings over the Underground view (P4-06). */
  readonly underground: UndergroundLayer;
  /** Landfills and street waste (P2-08). */
  readonly waste: WasteLayer;
  /** Status pins over civic buildings that do not work or are overloaded (P2-08). */
  readonly markers: FacilityMarkers;
  /** Local fires and the smoke of waste-to-energy stacks (P2-08). */
  readonly vfx: CityVfx;
  /** The zoning view: a light density map while a zone tool is in use and no overlay is shown (P2-08). */
  readonly zoning: OverlayLayer;
  setZoningView(on: boolean): void;
  readonly perf: PerfMonitor;
  /** Quality level and tilt-shift (T18). */
  readonly graphics: GraphicsControl;
  /** Land, highway and trees around the map (T18). */
  readonly backdrop: BackdropLayer;
  /** Tile under a CSS-pixel position of the canvas, `null` off the map. */
  screenToTile(px: number, py: number): TileCoord | null;
  /** CSS-pixel position of a tile's centre. */
  tileToScreen(x: number, y: number): ScreenPoint;
  /** Runs `cb(dtMs)` every frame before the simulation step. */
  onBeforeFrame(cb: (dtMs: number) => void): Unsubscribe;
  dispose(): void;
}

export function createRenderer(canvas: HTMLCanvasElement, session: GameSession, options: RendererOptions = {}): Renderer {
  const { engine, scene } = createEngine(canvas);
  const viewport = () => ({ width: canvas.clientWidth || 1, height: canvas.clientHeight || 1 });
  let world: World = session.state.world;
  // The terrain of the current city (P5-01): built once per world, shared by every layer and by picking.
  const terrain = (): TerrainSampler => terrainOf(session.state);
  const baseOf = (rect: TileRect): number => footprintBase(session.state, rect);
  setSceneTerrain(scene, terrain);

  const camera = new IsoCamera(scene, world.width, world.height, viewport);
  camera.setTerrain(terrain());
  // The world is static between edits, growth and camera moves: the shadow map is redrawn on demand.
  const lighting = createLighting(scene, { onDemandShadows: true });
  const material = vertexColorMaterial(scene);
  const chunks = new ChunkManager(scene, session, { material, shadows: lighting.shadows });
  chunks.addLayer(groundLayer);
  const buildings = new BuildingLayer();
  chunks.addLayer(buildings);
  const waste = new WasteLayer();
  chunks.addLayer(waste);
  // Power lines (P4-01): pylons and sagging wires (P4-06).
  chunks.addLayer(new NetworkLayer());
  const decor = new DecorLayer(scene, session, { material, shadows: lighting.shadows });
  const effects = new GrowthEffects(scene, session, { footprintOf: (id) => buildings.footprintOf(id), baseOf });
  const markers = new FacilityMarkers(scene, session, { heightOf: (b) => buildings.heightOf(b), baseOf });
  const vfx = new CityVfx(scene, session, {
    baseOf,
    emitters: () => markers.emitters,
    heightOf: (id) => {
      const b = session.state.buildingIndex.get(id);
      return b ? buildings.heightOf(b) : 0.6;
    },
  });
  const hover = new HoverHighlight(scene);
  const grid = new GridOverlay(scene, world.width, world.height, terrain());
  const overlays = new OverlayLayer(scene, session);
  // Pipes on the Underground view (P4-06): drawn only while it is on.
  const underground = new UndergroundLayer(scene, session);
  const zoning = new OverlayLayer(scene, session, { name: 'zoning', dim: 1, alphaScale: ZONING_ALPHA });
  let zoningOn = false;
  const perf = new PerfMonitor(engine, scene, { visible: options.perfOverlay ?? false });
  const graphics = new GraphicsControl(
    { engine, camera: camera.camera, lighting },
    { ...(options.graphics ? { initial: options.graphics } : {}), storage: options.graphicsStorage ?? null },
  );

  // Land around the map with the highway running on and trees (T18): static, no shadow pass.
  const backdrop = new BackdropLayer(scene, material, world, session.state.meta.seed, terrain());

  // New game or load: the land around the map follows the new world (highway, seed); another map
  // size also re-frames the camera and the grid.
  const unsubscribe = session.onChange((change) => {
    // A road built to the map edge or torn down there (P5-04): the outside roads follow.
    if (!change.full) {
      backdrop.refreshRoads(world, session.state.meta.seed, terrain());
      return;
    }
    const next = session.state.world;
    const resized = next.width !== world.width || next.height !== world.height;
    world = next;
    hover.hide();
    const t = terrain();
    backdrop.rebuild(world, session.state.meta.seed, t);
    // Another terrain needs new grid lines and a re-seated camera even on a map of the same size.
    grid.setMapSize(world.width, world.height, t);
    if (resized) camera.setMapSize(world.width, world.height);
    camera.setTerrain(t);
  });

  chunks.rebuildAll();
  decor.update();
  // A restored WebGL context comes back with an empty shadow map.
  const contextRestored = engine.onContextRestoredObservable.add(() => lighting.invalidateShadows());

  const hooks = new Set<(dtMs: number) => void>();
  let fittedVersion = -1;
  let last = performance.now();

  const frame = (): void => {
    const now = performance.now();
    const dt = now - last;
    last = now;
    for (const hook of hooks) hook(Math.min(dt, MAX_HOOK_DT_MS));
    const simStart = performance.now();
    const ticks = session.advance(dt);
    const simMs = performance.now() - simStart;
    // Parks funding below 60 % changes no tile but the parks' look (P3-12): their chunks get new colours in place.
    for (const { chunk, colors } of buildings.restyleParks(session.state)) {
      const mesh = chunks.getMesh(buildings.id, chunk);
      if (mesh) replacePackedColors(mesh, colors);
    }
    const rebuilt = chunks.update(CHUNK_BUDGET_MS);
    overlays.update();
    if (underground.visible !== (overlays.mode === 'underground')) underground.setVisible(overlays.mode === 'underground');
    // The zoning view gives way to any overlay the player shows (the density map included).
    const zoningMode = zoningOn && overlays.mode === 'none' ? 'density' : 'none';
    if (zoning.mode !== zoningMode) zoning.setMode(zoningMode);
    zoning.update();
    markers.update();
    // Buildings and decor cast shadows (the ground only receives them, but redrawing on any chunk is simpler).
    if (decor.update() || rebuilt > 0) lighting.invalidateShadows();
    const fxNow = performance.now();
    effects.update(fxNow);
    vfx.update(fxNow);
    if (camera.version !== fittedVersion) {
      fittedVersion = camera.version;
      // The visible ground spans the terrain's heights (all 0 on a flat map).
      const { minY, maxY } = terrain();
      const visible = [...camera.getViewCorners(minY), ...camera.getViewCorners(maxY + MAX_CASTER_HEIGHT)];
      lighting.fitShadowsToView(visible, new Vector3(world.width / 2, 0, world.height / 2), { min: minY, max: maxY });
      backdrop.cull([...camera.getViewCorners(minY), ...camera.getViewCorners(maxY + FOREST_TOP)]);
      hover.setWorldPerPixel(camera.worldPerPixel);
      markers.setWorldPerPixel(camera.worldPerPixel);
    }
    scene.render();
    perf.frame({
      now,
      cpuMs: performance.now() - now,
      simMs,
      ticks,
      chunksRebuilt: rebuilt,
      chunksPending: chunks.stats.pending,
      buildingChunks: chunks.timing(buildings.id),
    });
  };
  engine.runRenderLoop(frame);

  const resizeObserver = new ResizeObserver(() => {
    engine.resize();
    camera.resize();
  });
  resizeObserver.observe(canvas);

  return {
    engine,
    scene,
    camera,
    lighting,
    chunks,
    buildings,
    decor,
    effects,
    hover,
    grid,
    overlays,
    underground,
    waste,
    markers,
    vfx,
    zoning,
    setZoningView(on) {
      zoningOn = on;
    },
    perf,
    graphics,
    backdrop,
    screenToTile: (px, py) => screenToTile(camera.transform(), px, py, world.width, world.height, terrain()),
    tileToScreen: (x, y) => tileToScreen(camera.transform(), x, y, terrain()),
    onBeforeFrame(cb) {
      hooks.add(cb);
      return () => hooks.delete(cb);
    },
    dispose() {
      engine.stopRenderLoop(frame);
      contextRestored.remove();
      resizeObserver.disconnect();
      unsubscribe();
      hooks.clear();
      graphics.dispose();
      backdrop.dispose();
      effects.dispose();
      vfx.dispose();
      markers.dispose();
      underground.dispose();
      overlays.dispose();
      zoning.dispose();
      decor.dispose();
      chunks.dispose();
      perf.dispose();
      scene.dispose();
      engine.dispose();
    },
  };
}
