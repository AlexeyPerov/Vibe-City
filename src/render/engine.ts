// Babylon engine and scene for the game canvas. WebGL2 only: without it the player gets a clear
// message instead of a crash.

import { Engine } from '@babylonjs/core/Engines/engine';
import { Color4 } from '@babylonjs/core/Maths/math.color';
import { Scene } from '@babylonjs/core/scene';
import { HAZE } from './backdrop.ts';

/** Haze the land around the map fades into (backdrop.ts): no seam between the land and the sky. */
export const BACKGROUND = new Color4(HAZE[0], HAZE[1], HAZE[2], 1);

export class WebGl2UnavailableError extends Error {
  constructor() {
    super('WebGL 2 is not available in this browser');
    this.name = 'WebGl2UnavailableError';
  }
}

/** Probes WebGL2 on a throwaway canvas (asking the game canvas would pin its context type). */
export function isWebGl2Available(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return gl !== null;
  } catch {
    return false;
  }
}

export interface EngineBundle {
  engine: Engine;
  scene: Scene;
}

export function createEngine(canvas: HTMLCanvasElement): EngineBundle {
  if (!isWebGl2Available()) throw new WebGl2UnavailableError();
  const engine = new Engine(canvas, true, { stencil: true, disableWebGL2Support: false }, true);
  if (engine.webGLVersion < 2) {
    engine.dispose();
    throw new WebGl2UnavailableError();
  }
  const scene = new Scene(engine);
  // Input is ours (src/game/input.ts): no Babylon pointer/keyboard handling or picking on move.
  scene.detachControl();
  scene.skipPointerMovePicking = true;
  scene.clearColor = BACKGROUND.clone();
  return { engine, scene };
}

/** Full-screen notice used when the renderer cannot start. */
export function showRenderError(message: string, detail = ''): HTMLElement {
  const box = document.createElement('div');
  box.setAttribute('role', 'alert');
  box.dataset.testid = 'render-error';
  box.style.cssText = [
    'position:fixed',
    'inset:0',
    'display:flex',
    'flex-direction:column',
    'align-items:center',
    'justify-content:center',
    'gap:8px',
    'padding:24px',
    'text-align:center',
    'font:15px/1.4 system-ui,sans-serif',
    'color:#e9eef2',
    'background:#1d232b',
  ].join(';');
  const title = document.createElement('strong');
  title.textContent = message;
  title.style.fontSize = '18px';
  box.append(title);
  if (detail) {
    const text = document.createElement('span');
    text.textContent = detail;
    text.style.opacity = '0.75';
    box.append(text);
  }
  document.body.append(box);
  return box;
}
