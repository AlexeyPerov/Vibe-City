// What lies under the city (P4-06, answer B5 "б"): drawn only on the Underground view. Over the dimmed surface and the
// view's watered tiles (overlay-modes.ts), the pipes are a network of their own: each pipe tile a short pipe from its
// centre to every pipe tile beside it (by side, like the masks of the roads), with a joint where three or four meet; a
// broken tile red with a white cross; the water buildings outlined in light blue. One mesh for the whole map, rebuilt
// when the pipes or the buildings change and only while the view is on; drawn over everything (like the overlays,
// D-42), so a building never hides a pipe. Not tied to water: proto-6 lays the subway into the same view as another
// kind of line.

import { Constants } from '@babylonjs/core/Engines/constants';
import { Material } from '@babylonjs/core/Materials/material';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import { producesFor } from '../core/config/civic.ts';
import type { WorldChange } from '../core/events.ts';
import type { GameState } from '../core/state.ts';
import { PipeCode, type World } from '../core/world/world.ts';
import type { GameSession, Unsubscribe } from '../game/session.ts';
import { MeshBuilder, type MeshData, type Rgb } from '../procgen/mesh-data.ts';
import { hex } from '../procgen/palette.ts';
import { replaceGeometry, toMesh } from './mesh-convert.ts';
import { PIPE_BROKEN_COLOR, PIPE_COLOR } from './overlay-modes.ts';
import { terrainOf } from './terrain/height-sampler.ts';

/** Half width of a pipe and of its dark casing (tile units). */
const PIPE_HALF = 0.085;
const CASING_HALF = 0.12;
/** The pipes lie just over the ground and the view's tiles. */
const Y = 0.03;

const PIPE = hex(PIPE_COLOR);
const BROKEN = hex(PIPE_BROKEN_COLOR);
const CASING = hex(0x0f1e4a);
const JOINT = hex(0x6f93ff);
const CROSS = hex(0xffffff);
const BUILDING = hex(0x8fd3ff);

function pipeAt(world: World, x: number, y: number): number {
  return x >= 0 && y >= 0 && x < world.width && y < world.height ? (world.pipe[y * world.width + x] ?? 0) : 0;
}

/** Which of the four neighbours of a pipe tile have a pipe (whole or broken): north, east, south, west. */
export function pipeLinks(world: World, x: number, y: number): [boolean, boolean, boolean, boolean] {
  return [pipeAt(world, x, y - 1) !== 0, pipeAt(world, x + 1, y) !== 0, pipeAt(world, x, y + 1) !== 0, pipeAt(world, x - 1, y) !== 0];
}

/** A flat rectangle on the ground (y = `Y` + `lift`). */
function flat(b: MeshBuilder, x0: number, z0: number, x1: number, z1: number, color: Rgb, lift = 0): void {
  b.rect({ o: [x0, Y + lift, z0], u: [x1 - x0, 0, 0], v: [0, 0, z1 - z0] }, color);
}

/** One tile of pipe: casing and pipe from the centre to each linked side; a joint where three or four meet. */
function pipeTile(b: MeshBuilder, world: World, x: number, y: number): void {
  const broken = pipeAt(world, x, y) === PipeCode.Broken;
  const [n, e, s, w] = pipeLinks(world, x, y);
  const cx = x + 0.5;
  const cz = y + 0.5;
  const color = broken ? BROKEN : PIPE;
  for (const [half, c, lift] of [[CASING_HALF, CASING, 0], [PIPE_HALF, color, 0.001]] as const) {
    flat(b, cx - half, cz - half, cx + half, cz + half, c, lift);
    if (n) flat(b, cx - half, y, cx + half, cz - half, c, lift);
    if (s) flat(b, cx - half, cz + half, cx + half, y + 1, c, lift);
    if (w) flat(b, x, cz - half, cx - half, cz + half, c, lift);
    if (e) flat(b, cx + half, cz - half, x + 1, cz + half, c, lift);
  }
  const links = Number(n) + Number(e) + Number(s) + Number(w);
  if (!broken && links >= 3) flat(b, cx - 0.05, cz - 0.05, cx + 0.05, cz + 0.05, JOINT, 0.002);
  if (broken) {
    // A white cross over the broken tile: two thin diagonal bars.
    const r = 0.16;
    const t = 0.03;
    b.quad([cx - r - t, Y + 0.002, cz - r + t], [cx - r + t, Y + 0.002, cz - r - t], [cx + r + t, Y + 0.002, cz + r - t], [cx + r - t, Y + 0.002, cz + r + t], CROSS);
    b.quad([cx - r + t, Y + 0.002, cz + r + t], [cx - r - t, Y + 0.002, cz + r - t], [cx + r - t, Y + 0.002, cz - r - t], [cx + r + t, Y + 0.002, cz - r + t], CROSS);
  }
}

/** The outline of a water building's footprint (it joins the pipes it touches). */
function buildingOutline(b: MeshBuilder, x: number, y: number, w: number, h: number): void {
  const t = 0.07;
  flat(b, x, y, x + w, y + t, BUILDING);
  flat(b, x, y + h - t, x + w, y + h, BUILDING);
  flat(b, x, y + t, x + t, y + h - t, BUILDING);
  flat(b, x + w - t, y + t, x + w, y + h - t, BUILDING);
}

/** Everything the Underground view draws over its tiles: water buildings' outlines, then the pipes. `null`: nothing. */
export function buildUnderground(state: GameState): MeshData | null {
  const { world } = state;
  const b = new MeshBuilder({ ao: null });
  let any = false;
  for (const building of state.buildings) {
    if (producesFor(building.kind) !== 'water' && building.kind !== 'water_treatment') continue;
    buildingOutline(b, building.x, building.y, building.w, building.h);
    any = true;
  }
  for (let y = 0; y < world.height; y++) {
    for (let x = 0; x < world.width; x++) {
      if (pipeAt(world, x, y) === 0) continue;
      pipeTile(b, world, x, y);
      any = true;
    }
  }
  if (!any) return null;
  const data = b.build();
  // On terrain (P5-01) the view lies over the ground and the water: drawn over everything, it only has to land on
  // the right place of the screen, so every vertex is lifted by the surface under it.
  const terrain = terrainOf(state);
  if (!terrain.flat) {
    const p = data.positions;
    for (let k = 0; k < p.length; k += 3) p[k + 1] = p[k + 1]! + terrain.surfaceY(p[k]!, p[k + 2]!);
  }
  return data;
}

export type UndergroundSource = Pick<GameSession, 'state' | 'onChange'>;

/** The Underground view's own geometry (see the header): one mesh, rebuilt lazily while shown. */
export class UndergroundLayer {
  readonly #scene: Scene;
  readonly #session: UndergroundSource;
  readonly #material: StandardMaterial;
  readonly #unsubscribe: Unsubscribe;
  #mesh: Mesh | null = null;
  #dirty = true;
  #visible = false;
  /** Rebuilds since start (tests, perf). */
  builds = 0;

  constructor(scene: Scene, session: UndergroundSource) {
    this.#scene = scene;
    this.#session = session;
    const material = new StandardMaterial('underground', scene);
    material.disableLighting = true;
    material.emissiveColor = Color3.White();
    material.diffuseColor = Color3.Black();
    material.specularColor = Color3.Black();
    material.backFaceCulling = false;
    material.transparencyMode = Material.MATERIAL_ALPHABLEND;
    material.disableDepthWrite = true;
    material.depthFunction = Constants.ALWAYS;
    this.#material = material;
    this.#unsubscribe = session.onChange((c) => this.#onChange(c));
  }

  get visible(): boolean {
    return this.#visible;
  }

  /** Shows or hides the view's geometry; shown, it is rebuilt first if the city changed since. */
  setVisible(on: boolean): void {
    this.#visible = on;
    if (on) this.update();
    this.#mesh?.setEnabled(on && this.#mesh.getTotalIndices() > 0);
  }

  /** Rebuilds the mesh if it is shown and stale. Returns whether it did. */
  update(): boolean {
    if (!this.#visible || !this.#dirty) return false;
    this.#dirty = false;
    const data = buildUnderground(this.#session.state);
    this.builds += 1;
    if (!data) {
      this.#mesh?.setEnabled(false);
      return true;
    }
    if (!this.#mesh) {
      this.#mesh = toMesh('underground', data, this.#scene);
      this.#mesh.material = this.#material;
      this.#mesh.isPickable = false;
      // Over the overlays (alphaIndex 0), under the markers (10) and the tool previews.
      this.#mesh.alphaIndex = 5;
      this.#mesh.alwaysSelectAsActiveMesh = true;
    } else {
      replaceGeometry(this.#mesh, data);
    }
    this.#mesh.setEnabled(true);
    return true;
  }

  dispose(): void {
    this.#unsubscribe();
    this.#mesh?.dispose(false, false);
    this.#material.dispose();
  }

  #onChange(change: WorldChange): void {
    const { tiles } = change.dirty;
    if (change.full || tiles.networks.size > 0 || tiles.buildings.size > 0 || change.buildingsAdded.length > 0 || change.buildingsRemoved.length > 0) {
      this.#dirty = true;
      if (this.#visible) this.update();
    }
  }
}
