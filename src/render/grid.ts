// Tile grid over the whole map: one line system, one draw call. Visible when the player turns it
// on (G) or while a build tool forces it (T04: `setForced(true)` for the tool's lifetime).

import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder';
import type { LinesMesh } from '@babylonjs/core/Meshes/linesMesh';
import type { Scene } from '@babylonjs/core/scene';
import type { TerrainSampler } from './terrain/height-sampler.ts';

/** Above the ground quads, below the hover frame. */
const GRID_Y = 0.012;
const GRID_COLOR = new Color3(0.12, 0.2, 0.1);
const GRID_ALPHA = 0.22;

export class GridOverlay {
  readonly #scene: Scene;
  #mesh: LinesMesh | null = null;
  #user = false;
  #forced = false;

  constructor(scene: Scene, width: number, height: number, terrain: TerrainSampler | null = null) {
    this.#scene = scene;
    this.setMapSize(width, height, terrain);
  }

  /** Shown on screen (player toggle or forced by a tool). */
  get visible(): boolean {
    return this.#user || this.#forced;
  }

  /** The player's own setting (G). */
  get userVisible(): boolean {
    return this.#user;
  }

  toggle(): boolean {
    this.setUserVisible(!this.#user);
    return this.#user;
  }

  setUserVisible(visible: boolean): void {
    this.#user = visible;
    this.#sync();
  }

  /** Build tools keep the grid on regardless of the player's setting. */
  setForced(forced: boolean): void {
    this.#forced = forced;
    this.#sync();
  }

  /**
   * A new map: lines over its tiles. On terrain (P5-01) every line bends at each tile corner, over the ground or the
   * water (a tile edge is straight between its corners on the terrain's facets).
   */
  setMapSize(width: number, height: number, terrain: TerrainSampler | null = null): void {
    this.#mesh?.dispose();
    const lines: Vector3[][] = [];
    if (!terrain || terrain.flat) {
      for (let x = 0; x <= width; x++) lines.push([new Vector3(x, GRID_Y, 0), new Vector3(x, GRID_Y, height)]);
      for (let y = 0; y <= height; y++) lines.push([new Vector3(0, GRID_Y, y), new Vector3(width, GRID_Y, y)]);
    } else {
      const at = (x: number, z: number): Vector3 => new Vector3(x, GRID_Y + terrain.surfaceY(x, z), z);
      for (let x = 0; x <= width; x++) lines.push(Array.from({ length: height + 1 }, (_, z) => at(x, z)));
      for (let y = 0; y <= height; y++) lines.push(Array.from({ length: width + 1 }, (_, x) => at(x, y)));
    }
    const mesh = CreateLineSystem('grid', { lines }, this.#scene);
    mesh.color = GRID_COLOR;
    mesh.alpha = GRID_ALPHA;
    mesh.isPickable = false;
    mesh.freezeWorldMatrix();
    this.#mesh = mesh;
    this.#sync();
  }

  dispose(): void {
    this.#mesh?.dispose();
    this.#mesh = null;
  }

  #sync(): void {
    this.#mesh?.setEnabled(this.visible);
  }
}
