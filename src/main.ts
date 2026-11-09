import { mount } from 'svelte';
import { createNewGame, isMapSize } from './core/state.ts';
import { installDebugApi, type DebugViews } from './game/debug-api.ts';
import { createInput } from './game/input.ts';
import { isSpeed } from './game/loop.ts';
import { GameSession } from './game/session.ts';
import { ToolController } from './game/tools/index.ts';
import { createToolView } from './game/tools/render-view.ts';
import { randomSeed, UiBridge } from './game/ui-bridge.ts';
import { showRenderError, WebGl2UnavailableError } from './render/engine.ts';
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
// A random seed is fine here: only the core has to be deterministic. Until saves (T14) the game
// always starts a new city.
const seed = Number.isFinite(seedParam) ? seedParam : randomSeed();
const sizeParam = Number(params.get('size'));
const speedParam = Number(params.get('speed') ?? 1);

const session = new GameSession(
  createNewGame({
    seed,
    ...(isMapSize(sizeParam) ? { size: sizeParam } : {}),
    createdAt: new Date().toISOString(),
  }),
  { devCommands: debug, speed: isSpeed(speedParam) ? speedParam : 1 },
);

// The renderer owns the frame loop: it advances the session every frame (T02).
let views: DebugViews | null = null;
try {
  const renderer = createRenderer(canvas, session, {
    shadows: params.get('shadows') !== '0',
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
    now: () => new Date().toISOString(),
  });
  renderer.onBeforeFrame(() => ui.update(performance.now()));
  bridge = ui;
}

if (debug) installDebugApi(session, views, bridge);

mount(App, { target: uiRoot, props: { bridge, tools: views?.tools ?? null } });
