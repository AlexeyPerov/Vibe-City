// Performance overlay (F3): FPS, frame time (avg/max over 2 s), CPU/GPU time, draw calls, active
// meshes, simulation tick time, chunk rebuilds and the building chunk rebuild time (avg/max over the
// last 32 rebuilds, T12). The same numbers back `__city.perf()`.

import type { Engine } from '@babylonjs/core/Engines/engine';
// GPU timer queries: the base counter API and its WebGL implementation are separate side effects.
import '@babylonjs/core/Engines/AbstractEngine/abstractEngine.timeQuery';
import '@babylonjs/core/Engines/Extensions/engine.query';
import { EngineInstrumentation } from '@babylonjs/core/Instrumentation/engineInstrumentation';
import { SceneInstrumentation } from '@babylonjs/core/Instrumentation/sceneInstrumentation';
import type { Scene } from '@babylonjs/core/scene';
import type { LayerTiming } from './chunks/chunk-manager.ts';

export interface PerfStats {
  /** Frames rendered since start. */
  frames: number;
  fps: number;
  /** Time between frames over the last 2 s, ms. */
  frameMs: number;
  frameMsMax: number;
  /** Our work per frame (input, simulation, chunk rebuilds, scene.render), average ms. */
  cpuMs: number;
  /** The longest of those frames over the last 2 s, ms (T19: the frame after an edit). */
  cpuMsMax: number;
  /** GPU time per frame (EXT_disjoint_timer_query), `null` where the browser hides it. */
  gpuMs: number | null;
  drawCalls: number;
  activeMeshes: number;
  /** Meshes in the scene (enabled or not): must not grow while dragging a tool. */
  meshes: number;
  /** Average simulation time per tick over the window, ms (0 when paused). */
  tickMs: number;
  /** Ticks per second actually run. */
  ticksPerSecond: number;
  chunksRebuilt: number;
  chunksPending: number;
  /** Building chunk rebuilds since start and their time over the last 32 (CPU side, upload included), ms. */
  buildingChunkBuilds: number;
  buildingChunkMs: number;
  buildingChunkMsMax: number;
}

export interface FrameSample {
  /** `performance.now()` at the start of the frame. */
  now: number;
  cpuMs: number;
  simMs: number;
  ticks: number;
  chunksRebuilt: number;
  chunksPending: number;
  buildingChunks?: LayerTiming;
}

const WINDOW_MS = 2000;
const OVERLAY_REFRESH_MS = 250;

interface Sample {
  t: number;
  interval: number;
  cpu: number;
  sim: number;
  ticks: number;
}

export class PerfMonitor {
  readonly #scene: Scene;
  readonly #sceneInst: SceneInstrumentation;
  readonly #engineInst: EngineInstrumentation;
  #gpu: boolean;
  readonly #el: HTMLElement;
  #samples: Sample[] = [];
  #last = 0;
  #frames = 0;
  #drawCalls = 0;
  #chunksRebuilt = 0;
  #chunksPending = 0;
  #buildingChunks: LayerTiming = { builds: 0, lastMs: 0, avgMs: 0, maxMs: 0 };
  #shownAt = 0;

  constructor(engine: Engine, scene: Scene, options: { visible?: boolean; parent?: HTMLElement } = {}) {
    this.#scene = scene;
    this.#sceneInst = new SceneInstrumentation(scene);
    this.#engineInst = new EngineInstrumentation(engine);
    this.#gpu = Boolean(engine.getCaps().timerQuery);
    if (this.#gpu) {
      try {
        this.#engineInst.captureGPUFrameTime = true;
      } catch {
        this.#gpu = false; // the overlay must never take the game down
      }
    }
    this.#el = createOverlayElement();
    (options.parent ?? document.body).append(this.#el);
    this.setVisible(options.visible ?? false);
  }

  get visible(): boolean {
    return !this.#el.hidden;
  }

  setVisible(visible: boolean): void {
    this.#el.hidden = !visible;
    if (visible) this.#render();
  }

  toggle(): boolean {
    this.setVisible(!this.visible);
    return this.visible;
  }

  /** Records a finished frame; call right after `scene.render()`. */
  frame(s: FrameSample): void {
    this.#frames++;
    this.#drawCalls = this.#sceneInst.drawCallsCounter.current;
    this.#chunksRebuilt += s.chunksRebuilt;
    this.#chunksPending = s.chunksPending;
    if (s.buildingChunks) this.#buildingChunks = s.buildingChunks;
    if (this.#last > 0) this.#samples.push({ t: s.now, interval: s.now - this.#last, cpu: s.cpuMs, sim: s.simMs, ticks: s.ticks });
    this.#last = s.now;
    const cutoff = s.now - WINDOW_MS;
    let drop = 0;
    while (drop < this.#samples.length && this.#samples[drop]!.t < cutoff) drop++;
    if (drop > 0) this.#samples = this.#samples.slice(drop);
    if (this.visible && s.now - this.#shownAt >= OVERLAY_REFRESH_MS) {
      this.#shownAt = s.now;
      this.#render();
    }
  }

  stats(): PerfStats {
    const n = this.#samples.length;
    let interval = 0;
    let max = 0;
    let cpu = 0;
    let cpuMax = 0;
    let sim = 0;
    let ticks = 0;
    for (const s of this.#samples) {
      interval += s.interval;
      max = Math.max(max, s.interval);
      cpu += s.cpu;
      cpuMax = Math.max(cpuMax, s.cpu);
      sim += s.sim;
      ticks += s.ticks;
    }
    const gpuNs = this.#gpu ? this.#engineInst.gpuFrameTimeCounter.lastSecAverage : 0;
    return {
      frames: this.#frames,
      fps: interval > 0 ? (n * 1000) / interval : 0,
      frameMs: n > 0 ? interval / n : 0,
      frameMsMax: max,
      cpuMs: n > 0 ? cpu / n : 0,
      cpuMsMax: cpuMax,
      gpuMs: this.#gpu && gpuNs > 0 ? gpuNs / 1e6 : null,
      drawCalls: this.#drawCalls,
      activeMeshes: this.#scene.getActiveMeshes().length,
      meshes: this.#scene.meshes.length,
      tickMs: ticks > 0 ? sim / ticks : 0,
      ticksPerSecond: interval > 0 ? (ticks * 1000) / interval : 0,
      chunksRebuilt: this.#chunksRebuilt,
      chunksPending: this.#chunksPending,
      buildingChunkBuilds: this.#buildingChunks.builds,
      buildingChunkMs: this.#buildingChunks.avgMs,
      buildingChunkMsMax: this.#buildingChunks.maxMs,
    };
  }

  dispose(): void {
    this.#sceneInst.dispose();
    this.#engineInst.dispose();
    this.#el.remove();
  }

  #render(): void {
    const s = this.stats();
    const gpu = s.gpuMs === null ? 'n/a' : `${s.gpuMs.toFixed(1)} ms`;
    this.#el.textContent = [
      `FPS ${s.fps.toFixed(0).padStart(3)}   frame ${s.frameMs.toFixed(1)} / max ${s.frameMsMax.toFixed(1)} ms`,
      `cpu ${s.cpuMs.toFixed(2)} / max ${s.cpuMsMax.toFixed(1)} ms   gpu ${gpu}`,
      `draw calls ${s.drawCalls}   active meshes ${s.activeMeshes} / ${s.meshes}`,
      `tick ${s.tickMs.toFixed(3)} ms   ${s.ticksPerSecond.toFixed(0)} ticks/s`,
      `chunks rebuilt ${s.chunksRebuilt}   pending ${s.chunksPending}`,
      `building chunk ${s.buildingChunkMs.toFixed(2)} avg / ${s.buildingChunkMsMax.toFixed(2)} max ms   (${s.buildingChunkBuilds})`,
    ].join('\n');
  }
}

function createOverlayElement(): HTMLElement {
  const el = document.createElement('div');
  el.dataset.testid = 'perf-overlay';
  el.style.cssText = [
    // Top left under the HUD's city card: the bottom-left corner holds the demand bars and overlays.
    'position:fixed',
    'left:10px',
    'top:62px',
    'z-index:10',
    'padding:6px 9px',
    'border-radius:6px',
    'background:rgb(16 22 28 / 0.72)',
    'color:#dfe9e1',
    'font:11px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace',
    'white-space:pre',
    'pointer-events:none',
    'user-select:none',
  ].join(';');
  return el;
}
