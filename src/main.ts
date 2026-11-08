import { mount } from 'svelte';
import { createNewGame, isMapSize } from './core/state.ts';
import { installDebugApi } from './game/debug-api.ts';
import { isSpeed } from './game/loop.ts';
import { GameSession } from './game/session.ts';
import App from './ui/App.svelte';

const canvas = document.querySelector<HTMLCanvasElement>('canvas#game');
const uiRoot = document.querySelector<HTMLElement>('#ui');
if (!canvas || !uiRoot) {
  throw new Error('index.html must contain <canvas id="game"> and <div id="ui">');
}

const params = new URLSearchParams(window.location.search);
const debug = import.meta.env.DEV || params.get('debug') === '1';

const seedParam = Number.parseInt(params.get('seed') ?? '', 10);
// A wall-clock seed is fine here: only the core has to be deterministic.
const seed = Number.isFinite(seedParam) ? seedParam : Date.now();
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

if (debug) installDebugApi(session);

// Until the renderer (T02) owns the frame loop, drive the simulation from here.
let lastFrame = performance.now();
const frame = (now: number): void => {
  session.advance(now - lastFrame);
  lastFrame = now;
  requestAnimationFrame(frame);
};
requestAnimationFrame(frame);

mount(App, { target: uiRoot });
