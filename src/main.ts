import { mount } from 'svelte';
import { createNewGame, isMapSize } from './core/state.ts';
import { isMapPreset } from './core/types.ts';
import { installDebugApi, type DebugViews } from './game/debug-api.ts';
import { createInput } from './game/input.ts';
import { isSpeed } from './game/loop.ts';
import { chooseStartGame, SaveManager, type SaveSource } from './game/saves.ts';
import { GameSession } from './game/session.ts';
import { ToolController } from './game/tools/index.ts';
import { createToolView } from './game/tools/render-view.ts';
import { randomSeed, UiBridge } from './game/ui-bridge.ts';
import { localStorageStash } from './persistence/autosave.ts';
import { getSaveStore, loadFixture } from './persistence/store.ts';
import { showRenderError, WebGl2UnavailableError } from './render/engine.ts';
import { browserSettingsStorage, isGraphicsQuality, loadGraphics } from './render/quality.ts';
import { createRenderer } from './render/renderer.ts';
import App from './ui/App.svelte';

const canvas = document.querySelector<HTMLCanvasElement>('canvas#game');
const uiRoot = document.querySelector<HTMLElement>('#ui');
if (!canvas || !uiRoot) {
  throw new Error('index.html must contain <canvas id="game"> and <div id="ui">');
}

/** Zoom (tiles across the screen) a notification click brings the camera to, at most. */
const FOCUS_ZOOM_TILES = 28;

const params = new URLSearchParams(window.location.search);
const debug = import.meta.env.DEV || params.get('debug') === '1';

const seedParam = Number.parseInt(params.get('seed') ?? '', 10);
// A random seed is fine here: only the core has to be deterministic.
const seed = Number.isFinite(seedParam) ? seedParam : randomSeed();
const sizeParam = Number(params.get('size'));
// `?preset=hills|coast|river|lakes|flat` — the terrain of a new city (P5-01); flat by default.
const presetParam = params.get('preset');
const speedParam = Number(params.get('speed') ?? 1);
const isoNow = (): string => new Date().toISOString();

// Saves (T14): files in ./saves/ under `npm run dev`, IndexedDB in the static build. The page starts
// from `?load=<name>` / `?load=fixture:<name>`, a new city for `?seed=` / `?size=` / `?preset=`, else the autosave.
const saveSource: SaveSource = {
  store: getSaveStore(),
  fixture: (name) => loadFixture(name),
  stash: localStorageStash(),
};
const start = await chooseStartGame(params, saveSource, () =>
  createNewGame({
    seed,
    ...(isMapSize(sizeParam) ? { size: sizeParam } : {}),
    ...(isMapPreset(presetParam) ? { preset: presetParam } : {}),
    createdAt: isoNow(),
  }),
);
if (start.error) console.warn(`Could not load "${start.requested}" (${start.error.code}): ${start.error.message}`);

const session = new GameSession(start.state, { devCommands: debug, speed: isSpeed(speedParam) ? speedParam : 1 });
const saves = new SaveManager(session, {
  ...saveSource,
  now: isoNow,
  clock: () => performance.now(),
  autosave: params.get('autosave') !== '0',
  startup: start,
  onAutosaveError: (error) => console.warn('Autosave failed:', error),
});
// Leaving the tab (switching away, closing, reloading) autosaves a game that was played.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') void saves.autosave.hidden();
});

// Graphics settings (T18) live in localStorage; `?quality=low|high` (or `?shadows=0` = low) overrides
// them for this page without changing what is stored.
const graphicsStorage = browserSettingsStorage();
const storedGraphics = loadGraphics(graphicsStorage);
const qualityParam = params.get('shadows') === '0' ? 'low' : params.get('quality');
const graphics = isGraphicsQuality(qualityParam) ? { ...storedGraphics, quality: qualityParam } : storedGraphics;

// The renderer owns the frame loop: it advances the session every frame (T02).
let views: DebugViews | null = null;
try {
  const renderer = createRenderer(canvas, session, {
    graphics,
    graphicsStorage,
    perfOverlay: params.get('debug') === '1',
  });
  const input = createInput(canvas, session, renderer);
  views = { renderer, input, tools: new ToolController(session, input, createToolView(renderer)) };
} catch (error) {
  if (!(error instanceof WebGl2UnavailableError)) throw error;
  showRenderError('This game needs WebGL 2', 'Please open it in a recent version of Chrome, Edge, Firefox or Safari.');
}

// The HUD (T13) reads snapshots of the bridge, refreshed by the frame loop at most 10 times a second.
let bridge: UiBridge | null = null;
if (views) {
  const { renderer, tools } = views;
  const ui = new UiBridge(session, {
    tools,
    focusTile: (tile) => {
      if (renderer.camera.zoom > FOCUS_ZOOM_TILES) renderer.camera.setZoom(FOCUS_ZOOM_TILES);
      renderer.camera.focus(tile.x + 0.5, tile.y + 0.5);
    },
    now: isoNow,
    saves,
    overlays: renderer.overlays,
    graphics: renderer.graphics,
  });
  renderer.onBeforeFrame(() => ui.update(performance.now()));
  bridge = ui;
}

if (debug) installDebugApi(session, views, bridge, saves);

mount(App, { target: uiRoot, props: { bridge, tools: views?.tools ?? null } });
