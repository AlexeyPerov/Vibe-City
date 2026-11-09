// Graphics quality and post effects (T18, D-45). `GraphicsControl` applies the settings of
// quality.ts to the running renderer and keeps them in localStorage; HUD components read it through
// the store contract (`subscribe`).
//
// - `high`: sun shadows, the device pixel ratio (crisp on high-DPI screens), optional tilt-shift;
// - `low`: no shadows, no post effects, rendering at CSS-pixel resolution (a quarter of the pixels
//   on a 2× screen). The colour look is the same on both levels: it lives in the vertex colours and
//   the lights, not in post-processing.
// - Tilt-shift: two separable blur passes whose radius grows towards the top and bottom of the
//   screen, with a touch of saturation and a vignette, like a photo of a miniature. The scene then
//   renders into a multisampled target first, so edges stay antialiased.

import type { Camera } from '@babylonjs/core/Cameras/camera';
import type { Engine } from '@babylonjs/core/Engines/engine';
import { ShaderStore } from '@babylonjs/core/Engines/shaderStore';
import { PostProcess } from '@babylonjs/core/PostProcesses/postProcess';
import type { Lighting } from './lighting.ts';
import { DEFAULT_GRAPHICS, saveGraphics, type GraphicsQuality, type GraphicsSettings, type SettingsStorage } from './quality.ts';

/** Half height of the sharp band around the screen centre, in screen heights. */
export const TILT_SHIFT_BAND = 0.16;
/** Blur radius at the top and bottom edge, CSS pixels. */
export const TILT_SHIFT_RADIUS = 7;
const TILT_SHIFT_SATURATION = 1.12;
const TILT_SHIFT_VIGNETTE = 0.35;
const TILT_SHIFT_SAMPLES = 4;

const SHADER = 'cityTiltShift';
ShaderStore.ShadersStore[`${SHADER}FragmentShader`] = `
precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform vec2 blurStep;
uniform float band;
uniform float saturation;
uniform float vignette;
void main(void) {
  float off = max(0.0, abs(vUV.y - 0.5) - band) / (0.5 - band);
  vec2 radius = blurStep * off * off;
  vec4 sum = vec4(0.0);
  float total = 0.0;
  for (int i = -6; i <= 6; i++) {
    float t = float(i) / 6.0;
    float w = exp(-2.5 * t * t);
    sum += texture2D(textureSampler, vUV + radius * t) * w;
    total += w;
  }
  vec4 color = sum / total;
  float luma = dot(color.rgb, vec3(0.299, 0.587, 0.114));
  color.rgb = mix(vec3(luma), color.rgb, saturation);
  vec2 c = vUV - 0.5;
  color.rgb *= 1.0 - vignette * dot(c, c);
  gl_FragColor = vec4(clamp(color.rgb, 0.0, 1.0), 1.0);
}
`;

export interface GraphicsTargets {
  engine: Engine;
  camera: Camera;
  lighting: Pick<Lighting, 'setShadowsEnabled'>;
}

export interface GraphicsControlOptions {
  initial?: GraphicsSettings;
  /** Where changes are kept (`null`: nowhere, e.g. tests). */
  storage?: SettingsStorage | null;
}

type Listener = (settings: GraphicsSettings) => void;

export class GraphicsControl {
  readonly #targets: GraphicsTargets;
  readonly #storage: SettingsStorage | null;
  readonly #listeners = new Set<Listener>();
  /** Hardware scaling the engine started with (1 / device pixel ratio). */
  readonly #highScaling: number;
  #settings: GraphicsSettings;
  #passes: PostProcess[] = [];

  constructor(targets: GraphicsTargets, options: GraphicsControlOptions = {}) {
    this.#targets = targets;
    this.#storage = options.storage ?? null;
    this.#highScaling = targets.engine.getHardwareScalingLevel();
    this.#settings = options.initial ?? DEFAULT_GRAPHICS;
    this.#apply();
  }

  get settings(): GraphicsSettings {
    return this.#settings;
  }

  get quality(): GraphicsQuality {
    return this.#settings.quality;
  }

  /** Tilt-shift is on and drawn (it needs `high`). */
  get tiltShiftActive(): boolean {
    return this.#passes.length > 0;
  }

  /** Changes settings, applies them and remembers them in the storage. */
  set(patch: Partial<GraphicsSettings>): void {
    const next = { ...this.#settings, ...patch };
    if (next.quality === this.#settings.quality && next.tiltShift === this.#settings.tiltShift) return;
    this.#settings = next;
    this.#apply();
    saveGraphics(this.#storage, next);
    for (const listener of this.#listeners) listener(next);
  }

  /** Svelte store contract: `run` gets the current settings now and after every change. */
  subscribe(run: Listener): () => void {
    this.#listeners.add(run);
    run(this.#settings);
    return () => this.#listeners.delete(run);
  }

  dispose(): void {
    this.#setTiltShift(false);
    this.#listeners.clear();
  }

  #apply(): void {
    const high = this.#settings.quality === 'high';
    const { engine, lighting } = this.#targets;
    lighting.setShadowsEnabled(high);
    const scaling = high ? this.#highScaling : Math.max(1, this.#highScaling);
    if (engine.getHardwareScalingLevel() !== scaling) engine.setHardwareScalingLevel(scaling);
    this.#setTiltShift(high && this.#settings.tiltShift);
  }

  #setTiltShift(on: boolean): void {
    if (on === this.tiltShiftActive) return;
    const { camera, engine } = this.#targets;
    if (!on) {
      for (const pass of this.#passes) pass.dispose(camera);
      this.#passes = [];
      return;
    }
    const pass = (name: string, horizontal: boolean): PostProcess => {
      const pp = new PostProcess(name, SHADER, ['blurStep', 'band', 'saturation', 'vignette'], null, 1, camera, undefined, engine);
      pp.onApplyObservable.add((effect) => {
        // Radius in texels of this pass's target: the same CSS-pixel blur at any device pixel ratio.
        const texels = TILT_SHIFT_RADIUS / engine.getHardwareScalingLevel();
        effect.setFloat2('blurStep', horizontal ? texels / pp.width : 0, horizontal ? 0 : texels / pp.height);
        effect.setFloat('band', TILT_SHIFT_BAND);
        effect.setFloat('saturation', horizontal ? 1 : TILT_SHIFT_SATURATION);
        effect.setFloat('vignette', horizontal ? 0 : TILT_SHIFT_VIGNETTE);
      });
      return pp;
    };
    const first = pass('tilt-shift-x', true);
    first.samples = Math.min(TILT_SHIFT_SAMPLES, engine.getCaps().maxMSAASamples ?? 1);
    this.#passes = [first, pass('tilt-shift-y', false)];
  }
}
