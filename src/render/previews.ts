// Tool previews (T04, ARCHITECTURE §7): flat quads just above the ground, drawn as thin instances of
// one unit quad per colour — mint green: tiles that change on release; amber: tiles that change but stay
// idle as things stand (zone lots and landfill tiles beyond road reach); magenta: tiles of the buildings
// a placement with Shift demolishes (P2-D53: drawn over the buildings, with a frame along their outer
// edges); red with a dark cross-hatch: tiles the action cannot touch (the hatch reads without telling red
// from green, and apart from the stripes of a map's "nothing serves it" tiles under it; drawn over the
// buildings like the demolition tiles, since a refusal is mostly a building in the way, P2-D59);
// yellow: the outline of a footprint (and of the buildings a density brush covers only in part, P2-09);
// blue dashes: what a civic building would reach (`area`, P2-08, filled by the placement tools of P2-09);
// charcoal smog, in three strengths: the pollution footprint — tiles a power plant, a waste-to-energy
// plant, new industry or a landfill would cost desirability (`harm`, P2-D55), whole tiles drawn over the buildings
// (rendering group 1, like the demolition tiles), so the homes in the smoke are veiled. All
// meshes are created once; matrix buffers are reused and only grow (doubling), so dragging never creates
// meshes (the perf overlay's mesh count stays put).

import '@babylonjs/core/Meshes/thinInstanceMesh';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import type { Scene } from '@babylonjs/core/scene';
import { reachRect } from '../core/sim/placement.ts';
import type { PlaceableKind, TileRect } from '../core/types.ts';
import type { PreviewTiles } from '../game/tools/preview-model.ts';
import { overlayMaterial } from './materials.ts';
import type { TilePattern } from './overlay-modes.ts';
import { TilePatternPlugin } from './tile-pattern-plugin.ts';
import { piecesOver, sceneTerrainOf } from './terrain/helper-quads.ts';
import type { TerrainSampler } from './terrain/height-sampler.ts';

/** Above the grid (0.012); the outline sits just above the hover frame (0.02). */
const TILE_Y = 0.016;
/** Height of the pollution footprint's quads (drawn after the scene; never on the tiles of the action itself). */
const HARM_Y = 0.014;
const OUTLINE_Y = 0.024;
/** Gap around each tile quad so single tiles read as tiles. */
const TILE_INSET = 0.05;
/** Outline width in screen pixels, clamped to a sane share of a tile (like the hover frame). */
const OUTLINE_PX = 3;
const MIN_OUTLINE = 0.04;
const MAX_OUTLINE = 0.16;
const INITIAL_CAPACITY = 64;

/** Colours and opacities of the preview layers (exported for the colour-vision test, P2-D59). */
export const PREVIEW_COLORS = {
  /**
   * Mint: a little bluer than a plain light green, so it stays apart from the amber warning tiles for
   * red–green colour-blind players too (P2-D59).
   */
  ok: { color: new Color3(0.62, 1, 0.8), alpha: 0.6 },
  /**
   * Amber-yellow: allowed and charged, a warning rather than a refusal. Yellower than the industrial
   * zone's orange (0xf2a42a), so it does not read as industrial lots of the zoning view (P2-08).
   */
  warn: { color: new Color3(1, 0.82, 0.12), alpha: 0.72 },
  /** Refused: red under a dark cross-hatch (`REFUSED_PATTERN`). */
  bad: { color: new Color3(0.98, 0.22, 0.18), alpha: 0.58 },
  /**
   * Magenta: allowed and charged, but it takes buildings down (P2-D53). Apart from red (refused), amber
   * (idle) and green, and from every zone colour of the zoning view.
   */
  demolish: { color: new Color3(0.93, 0.3, 1), alpha: 0.45 },
  outline: { color: new Color3(1, 0.84, 0.18), alpha: 0.95 },
  area: { color: new Color3(0.45, 0.78, 1), alpha: 0.85 },
  /**
   * Smog: a charcoal veil that darkens whatever lies under it — the power, waste and zoning views, grass
   * and houses — and is none of the colours above or of the zones; neutral grey, so it does not read as the
   * olive of land an overlay leaves untinted. Stronger where the loss is bigger (P2-D55).
   */
  harm: [
    { color: new Color3(0.13, 0.12, 0.14), alpha: 0.3 },
    { color: new Color3(0.13, 0.12, 0.14), alpha: 0.46 },
    { color: new Color3(0.11, 0.1, 0.12), alpha: 0.62 },
  ],
} as const;
const COLORS = PREVIEW_COLORS;
/**
 * Rendering group of the demolition, refusal and smog layers: drawn after the scene with the depth cleared
 * (Babylon's default between groups), so the tiles of the buildings to be demolished — or in the way of a
 * refused placement — show over those buildings: a ground quad under a house is otherwise all but hidden by
 * it (P2-D53, P2-D59).
 */
const ON_TOP = 1;
/** The hue-independent cue of the refused tiles (P2-D59). */
export const REFUSED_PATTERN: TilePattern = 'cross';
/** The reach frame is thinner than the footprint outline and dashed, so the two never read as one. */
const AREA_WIDTH = 0.6;
const AREA_DASH = 0.5;

/**
 * What a placeable building would reach from (x, y) (P2-08 for P2-09): its footprint grown by the
 * catalog radius (Chebyshev distance from the nearest footprint tile, GAME_DESIGN §2–§3), clipped to
 * the map; `null` for a kind without a radius (utilities: the whole network). The tool preview draws
 * it as a dashed frame around the yellow footprint.
 */
export function effectArea(kind: PlaceableKind, x: number, y: number, width: number, height: number): TileRect | null {
  return reachRect(kind, x, y, width, height); // the core helper the tools use (P2-09)
}

/** One unit quad ([0,1]² in XZ) with a growable thin-instance matrix buffer. */
class QuadLayer {
  readonly mesh: Mesh;
  #matrices = new Float32Array(16 * INITIAL_CAPACITY);
  #count = 0;
  #resized = false;

  constructor(scene: Scene, name: string, style: { color: Color3; alpha: number }, renderingGroupId = 0, pattern: TilePattern = 'none') {
    const mesh = new Mesh(`preview-${name}`, scene);
    mesh.renderingGroupId = renderingGroupId;
    const vd = new VertexData();
    vd.positions = [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1];
    vd.normals = [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0];
    vd.indices = [0, 1, 2, 0, 2, 3];
    vd.applyToMesh(mesh, false);
    const material = overlayMaterial(scene, `preview-${name}`, style.color, style.alpha);
    if (pattern !== 'none' && !material.pluginManager?.getPlugin('TilePattern')) new TilePatternPlugin(material, pattern);
    mesh.material = material;
    mesh.isPickable = false;
    // Instances are spread over the map: skip culling by the unit quad's own bounds.
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.doNotSyncBoundingInfo = true;
    mesh.freezeWorldMatrix();
    mesh.thinInstanceSetBuffer('matrix', this.#matrices, 16, false);
    mesh.thinInstanceCount = 0;
    mesh.setEnabled(false);
    this.mesh = mesh;
  }

  begin(): void {
    this.#count = 0;
  }

  /**
   * Adds a quad covering `[x, x + w] × [z, z + d]` at height `y`, rising `dx` over its width and `dz` over its depth
   * (a piece laid on the terrain).
   */
  push(x: number, y: number, z: number, w: number, d: number, dx = 0, dz = 0): void {
    if ((this.#count + 1) * 16 > this.#matrices.length) {
      const grown = new Float32Array(this.#matrices.length * 2);
      grown.set(this.#matrices);
      this.#matrices = grown;
      this.#resized = true;
    }
    // Scale (w, 1, d) then translate (x, y, z); Babylon matrices keep the translation in 12..14.
    const m = this.#matrices;
    const o = this.#count * 16;
    m.fill(0, o, o + 16);
    m[o] = w;
    m[o + 1] = dx;
    m[o + 5] = 1;
    m[o + 9] = dz;
    m[o + 10] = d;
    m[o + 12] = x;
    m[o + 13] = y;
    m[o + 14] = z;
    m[o + 15] = 1;
    this.#count++;
  }

  commit(): void {
    const { mesh } = this;
    if (this.#resized) {
      this.#resized = false;
      mesh.thinInstanceSetBuffer('matrix', this.#matrices, 16, false);
    }
    mesh.thinInstanceCount = this.#count;
    if (this.#count > 0) mesh.thinInstanceBufferUpdated('matrix'); // uploads `thinInstanceCount` matrices
    mesh.setEnabled(this.#count > 0);
  }

  get count(): number {
    return this.#count;
  }

  dispose(): void {
    this.mesh.dispose();
  }
}

export class ToolPreviews {
  readonly #ok: QuadLayer;
  readonly #warn: QuadLayer;
  readonly #demolish: QuadLayer;
  readonly #demolishFrame: QuadLayer;
  readonly #bad: QuadLayer;
  readonly #outline: QuadLayer;
  readonly #area: QuadLayer;
  /** The pollution footprint by band: light, medium, strong. */
  readonly #harm: readonly QuadLayer[];
  #tiles: PreviewTiles | null = null;
  #outlineWidth = 0.08;
  readonly #scene: Scene;
  /** The terrain of the preview being drawn (P5-01), `null` on a flat map. */
  #terrain: TerrainSampler | null = null;

  constructor(scene: Scene) {
    this.#scene = scene;
    this.#ok = new QuadLayer(scene, 'ok', COLORS.ok);
    this.#warn = new QuadLayer(scene, 'warn', COLORS.warn);
    this.#demolish = new QuadLayer(scene, 'demolish', COLORS.demolish, ON_TOP);
    this.#demolishFrame = new QuadLayer(scene, 'demolish-frame', { color: COLORS.demolish.color, alpha: 0.95 }, ON_TOP);
    this.#bad = new QuadLayer(scene, 'bad', COLORS.bad, ON_TOP, REFUSED_PATTERN);
    this.#outline = new QuadLayer(scene, 'outline', COLORS.outline);
    this.#area = new QuadLayer(scene, 'area', COLORS.area);
    this.#harm = COLORS.harm.map((style, band) => new QuadLayer(scene, `harm-${band}`, style, ON_TOP));
  }

  /** Instances drawn per colour (debugging, tests); `demolishFrame` counts the edge quads around them. */
  get counts(): {
    ok: number;
    warn: number;
    demolish: number;
    demolishFrame: number;
    bad: number;
    outline: number;
    area: number;
    /** Footprint tiles per band. */
    harm: number[];
  } {
    return {
      harm: this.#harm.map((layer) => layer.count),
      ok: this.#ok.count,
      warn: this.#warn.count,
      demolish: this.#demolish.count,
      demolishFrame: this.#demolishFrame.count,
      bad: this.#bad.count,
      outline: this.#outline.count,
      area: this.#area.count,
    };
  }

  /** Draws a preview; `null` clears it. */
  show(tiles: PreviewTiles | null): void {
    this.#tiles = tiles;
    this.#terrain = sceneTerrainOf(this.#scene);
    this.#fillTiles(this.#ok, tiles?.ok ?? [], tiles?.width ?? 1);
    this.#fillTiles(this.#warn, tiles?.warn ?? [], tiles?.width ?? 1);
    this.#fillTiles(this.#demolish, tiles?.demolish ?? [], tiles?.width ?? 1);
    this.#fillTiles(this.#bad, tiles?.bad ?? [], tiles?.width ?? 1);
    this.#harm.forEach((layer, band) => this.#fillTiles(layer, tiles?.harm?.[band] ?? [], tiles?.width ?? 1, 0, HARM_Y));
    this.#fillOutline();
  }

  /** Keeps the outline about `OUTLINE_PX` wide on screen; call when the zoom changes. */
  setWorldPerPixel(worldPerPixel: number): void {
    const width = Math.min(MAX_OUTLINE, Math.max(MIN_OUTLINE, worldPerPixel * OUTLINE_PX));
    if (Math.abs(width - this.#outlineWidth) < 1e-4) return;
    this.#outlineWidth = width;
    this.#fillOutline();
  }

  dispose(): void {
    this.#ok.dispose();
    this.#warn.dispose();
    this.#demolish.dispose();
    this.#demolishFrame.dispose();
    this.#bad.dispose();
    this.#outline.dispose();
    this.#area.dispose();
    for (const layer of this.#harm) layer.dispose();
  }

  /** Adds a quad at height `y` over the ground: as it is on a flat map, cut by tiles and laid on the terrain else. */
  #put(layer: QuadLayer, x: number, y: number, z: number, w: number, d: number): void {
    const terrain = this.#terrain;
    if (!terrain) {
      layer.push(x, y, z, w, d);
      return;
    }
    for (const { x0, z0, x1, z1, h } of piecesOver(terrain, x, z, x + w, z + d)) {
      layer.push(x0, y + h[0], z0, x1 - x0, z1 - z0, h[1] - h[0], h[3] - h[0]);
    }
  }

  /** One quad per tile, `inset` in from its edges (whole tiles for the footprint, so its bands read as one area). */
  #fillTiles(layer: QuadLayer, tiles: readonly number[], width: number, inset = TILE_INSET, height = TILE_Y): void {
    const size = 1 - 2 * inset;
    layer.begin();
    for (const i of tiles) {
      const x = i % width;
      const y = (i - x) / width;
      this.#put(layer, x + inset, height, y + inset, size, size);
    }
    layer.commit();
  }

  #fillOutline(): void {
    const layer = this.#outline;
    layer.begin();
    const tiles = this.#tiles;
    const rects = tiles ? [tiles.outline, ...(tiles.outlines ?? [])] : [];
    for (const outline of rects) {
      const rect = outline && tiles ? clip(outline, tiles.width, tiles.height) : null;
      if (!rect) continue;
      const t = Math.min(this.#outlineWidth, rect.w / 4, rect.h / 4);
      const { x, y, w, h } = rect;
      this.#put(layer, x, OUTLINE_Y, y, w, t); // near edge
      this.#put(layer, x, OUTLINE_Y, y + h - t, w, t); // far edge
      this.#put(layer, x, OUTLINE_Y, y + t, t, h - 2 * t); // left edge
      this.#put(layer, x + w - t, OUTLINE_Y, y + t, t, h - 2 * t); // right edge
    }
    layer.commit();
    this.#fillDemolishFrame();
    this.#fillArea();
  }

  /** A frame along the outer edges of the demolition tiles (edges between two of them are skipped, so a 2×2 gets one frame). */
  #fillDemolishFrame(): void {
    const layer = this.#demolishFrame;
    layer.begin();
    const tiles = this.#tiles;
    const list = tiles?.demolish ?? [];
    if (tiles && list.length > 0) {
      const { width } = tiles;
      const set = new Set(list);
      const t = Math.min(this.#outlineWidth, 0.25);
      for (const i of list) {
        const x = i % width;
        const y = (i - x) / width;
        if (y === 0 || !set.has(i - width)) this.#put(layer, x, OUTLINE_Y, y, 1, t); // near edge
        if (!set.has(i + width)) this.#put(layer, x, OUTLINE_Y, y + 1 - t, 1, t); // far edge
        if (x === 0 || !set.has(i - 1)) this.#put(layer, x, OUTLINE_Y, y, t, 1); // left edge
        if (x === width - 1 || !set.has(i + 1)) this.#put(layer, x + 1 - t, OUTLINE_Y, y, t, 1); // right edge
      }
    }
    layer.commit();
  }

  /** The reach frame: dashes `AREA_DASH` of every tile along the edges of `tiles.area`. */
  #fillArea(): void {
    const layer = this.#area;
    layer.begin();
    const tiles = this.#tiles;
    const rect = tiles?.area ? clip(tiles.area, tiles.width, tiles.height) : null;
    if (rect) {
      const t = Math.min(this.#outlineWidth * AREA_WIDTH, rect.w / 4, rect.h / 4);
      const { x, y, w, h } = rect;
      const gap = (1 - AREA_DASH) / 2;
      for (let k = 0; k < w; k++) {
        this.#put(layer, x + k + gap, TILE_Y, y, AREA_DASH, t);
        this.#put(layer, x + k + gap, TILE_Y, y + h - t, AREA_DASH, t);
      }
      for (let k = 0; k < h; k++) {
        this.#put(layer, x, TILE_Y, y + k + gap, t, AREA_DASH);
        this.#put(layer, x + w - t, TILE_Y, y + k + gap, t, AREA_DASH);
      }
    }
    layer.commit();
  }
}

function clip(rect: TileRect, width: number, height: number): TileRect | null {
  const x0 = Math.max(0, rect.x);
  const y0 = Math.max(0, rect.y);
  const x1 = Math.min(width, rect.x + rect.w);
  const y1 = Math.min(height, rect.y + rect.h);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}
