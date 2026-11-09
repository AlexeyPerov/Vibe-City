// Renderer facade (ARCHITECTURE §7): engine, camera, light, chunked ground and buildings, decor,
// growth effects, data overlays, helpers and the frame loop. Each frame: before-frame hooks (input) →
// session.advance(dt) → chunk rebuilds within the budget → overlay recolouring → decor tile updates →
// effects → shadow fit → scene.render() → perf sample.
//
// Extension points for later tasks:
// - `chunks.addLayer(layer)` — chunked geometry: ground (chunks/ground.ts, T11), buildings (chunks/buildings.ts, T12);
// - `onBeforeFrame(cb)` — per-frame work before the simulation step (input, tool previews T04);
// - `grid.setForced(on)`, `hover.show(rect)` — build tools (T04);
// - `scene`, `lighting.shadows` — extra meshes (decor thin instances, previews);
// - `overlays.setMode(mode)` — data overlays (T15).

import type { Engine } from '@babylonjs/core/Engines/engine';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import type { TileCoord } from '../core/types.ts';
import type { World } from '../core/world/world.ts';
import type { GameSession, Unsubscribe } from '../game/session.ts';
import { IsoCamera } from './camera.ts';
import { ChunkManager } from './chunks/chunk-manager.ts';
import { BuildingLayer } from './chunks/buildings.ts';
import { buildMapSkirt, groundLayer } from './chunks/ground.ts';
import { DecorLayer } from './decor.ts';
import { GrowthEffects } from './effects.ts';
import { createEngine } from './engine.ts';
import { GridOverlay } from './grid.ts';
import { HoverHighlight } from './hover.ts';
import { createLighting, MAX_CASTER_HEIGHT, type Lighting } from './lighting.ts';
import { vertexColorMaterial } from './materials.ts';
import { toMesh } from './mesh-convert.ts';
import { OverlayLayer } from './overlays.ts';
import { PerfMonitor } from './perf.ts';
import { screenToTile, tileToScreen, type ScreenPoint } from './picking.ts';

/** Chunk rebuild budget per frame (ARCHITECTURE §7). */
export const CHUNK_BUDGET_MS = 4;
/** Longest frame step handed to before-frame hooks (after a stall or a hidden tab). */
const MAX_HOOK_DT_MS = 100;

export interface RendererOptions {
  /** Shadows on at start (default true). */
  shadows?: boolean;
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
  /** Data overlays: access, power, water, pollution, desirability (T15). */
  readonly overlays: OverlayLayer;
  readonly perf: PerfMonitor;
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

  const camera = new IsoCamera(scene, world.width, world.height, viewport);
  const lighting = createLighting(scene, { shadows: options.shadows ?? true });
  const material = vertexColorMaterial(scene);
  const chunks = new ChunkManager(scene, session, { material, shadows: lighting.shadows });
  chunks.addLayer(groundLayer);
  const buildings = new BuildingLayer();
  chunks.addLayer(buildings);
  const decor = new DecorLayer(scene, session, { material, shadows: lighting.shadows });
  const effects = new GrowthEffects(scene, session, { footprintOf: (id) => buildings.footprintOf(id) });
  const hover = new HoverHighlight(scene);
  const grid = new GridOverlay(scene, world.width, world.height);
  const overlays = new OverlayLayer(scene, session);
  const perf = new PerfMonitor(engine, scene, { visible: options.perfOverlay ?? false });

  let skirt: Mesh = makeSkirt();
  function makeSkirt(): Mesh {
    const mesh = toMesh('map-skirt', buildMapSkirt(world.width, world.height), scene);
    mesh.material = material;
    mesh.isPickable = false;
    mesh.freezeWorldMatrix();
    return mesh;
  }

  // New game or load with another map size: re-frame the camera, the grid and the skirt.
  const unsubscribe = session.onChange((change) => {
    if (!change.full) return;
    const next = session.state.world;
    const resized = next.width !== world.width || next.height !== world.height;
    world = next;
    hover.hide();
    if (!resized) return;
    camera.setMapSize(world.width, world.height);
    grid.setMapSize(world.width, world.height);
    skirt.dispose();
    skirt = makeSkirt();
  });

  chunks.rebuildAll();
  decor.update();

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
    const rebuilt = chunks.update(CHUNK_BUDGET_MS);
    overlays.update();
    decor.update();
    effects.update(performance.now());
    if (camera.version !== fittedVersion) {
      fittedVersion = camera.version;
      const visible = [...camera.getViewCorners(0), ...camera.getViewCorners(MAX_CASTER_HEIGHT)];
      lighting.fitShadowsToView(visible, new Vector3(world.width / 2, 0, world.height / 2));
      hover.setWorldPerPixel(camera.worldPerPixel);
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
    perf,
    screenToTile: (px, py) => screenToTile(camera.transform(), px, py, world.width, world.height),
    tileToScreen: (x, y) => tileToScreen(camera.transform(), x, y),
    onBeforeFrame(cb) {
      hooks.add(cb);
      return () => hooks.delete(cb);
    },
    dispose() {
      engine.stopRenderLoop(frame);
      resizeObserver.disconnect();
      unsubscribe();
      hooks.clear();
      effects.dispose();
      overlays.dispose();
      decor.dispose();
      chunks.dispose();
      perf.dispose();
      scene.dispose();
      engine.dispose();
    },
  };
}
