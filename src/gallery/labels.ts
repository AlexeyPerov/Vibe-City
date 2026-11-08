// HTML labels pinned to world points, re-projected every frame.

import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Scene } from '@babylonjs/core/scene';

export interface Label {
  el: HTMLElement;
  at: Vector3;
}

export class LabelLayer {
  private labels: Label[] = [];
  private readonly root: HTMLElement;
  private readonly scene: Scene;

  constructor(root: HTMLElement, scene: Scene) {
    this.root = root;
    this.scene = scene;
    scene.onAfterRenderObservable.add(() => this.update());
  }

  clear(): void {
    for (const l of this.labels) l.el.remove();
    this.labels = [];
  }

  /** Adds a label at `at`; returns the inner element to fill (it carries the CSS offset). */
  add(at: Vector3, className: string): HTMLElement {
    const el = document.createElement('div');
    el.className = `label ${className}`;
    const inner = document.createElement('span');
    inner.className = 'inner';
    el.appendChild(inner);
    this.root.appendChild(el);
    this.labels.push({ el, at });
    return inner;
  }

  private update(): void {
    const camera = this.scene.activeCamera;
    if (!camera) return;
    this.updateDensity();
    const engine = this.scene.getEngine();
    const rw = engine.getRenderWidth();
    const rh = engine.getRenderHeight();
    const canvas = engine.getRenderingCanvas();
    const sx = (canvas?.clientWidth ?? rw) / rw;
    const sy = (canvas?.clientHeight ?? rh) / rh;
    const viewport = camera.viewport.toGlobal(rw, rh);
    const transform = this.scene.getTransformMatrix();
    const world = Matrix.Identity();
    for (const l of this.labels) {
      const p = Vector3.Project(l.at, world, transform, viewport);
      l.el.style.transform = `translate(${(p.x * sx).toFixed(1)}px, ${(p.y * sy).toFixed(1)}px)`;
    }
  }

  /** Hides per-building labels while a 1x1 lot is too small on screen for them to fit. */
  private updateDensity(): void {
    const engine = this.scene.getEngine();
    const camera = this.scene.activeCamera!;
    const rw = engine.getRenderWidth();
    const viewport = camera.viewport.toGlobal(rw, engine.getRenderHeight());
    const t = this.scene.getTransformMatrix();
    const a = Vector3.Project(Vector3.Zero(), Matrix.Identity(), t, viewport);
    const b = Vector3.Project(new Vector3(1.3, 0, 1.3), Matrix.Identity(), t, viewport);
    const cssPerRender = (engine.getRenderingCanvas()?.clientWidth ?? rw) / rw;
    const pitch = Math.hypot(b.x - a.x, b.y - a.y) * cssPerRender;
    this.root.classList.toggle('compact', pitch < LabelLayer.MIN_ITEM_PITCH);
  }

  /** Screen distance (CSS px) between neighbouring 1x1 lots below which item labels hide. */
  static readonly MIN_ITEM_PITCH = 92;
}
