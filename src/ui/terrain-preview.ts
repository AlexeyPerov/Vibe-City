// The map preview of the New city dialog (proto-5 §10, answer В3 «а»): the map a seed, size and terrain preset would
// make, one pixel a tile — water by depth, land by height with light from the north-west, the highway, trees. It runs
// the real map generator (`generateMap`), so the preview is the map the city gets.

import { BALANCE } from '../core/config/balance.ts';
import { fork } from '../core/rng.ts';
import { RoadType, type MapPreset } from '../core/types.ts';
import { generateMap, MAPGEN_SALT } from '../core/world/mapgen.ts';
import { createWorld, type World } from '../core/world/world.ts';

type Rgb = readonly [number, number, number];

const SEA_SHALLOW: Rgb = [92, 168, 196];
const SEA_DEEP: Rgb = [38, 96, 150];
const LOW: Rgb = [126, 166, 86];
const MID: Rgb = [156, 168, 98];
const HIGH: Rgb = [176, 160, 124];
const TREE: Rgb = [70, 116, 62];
const HIGHWAY: Rgb = [70, 72, 78];

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  const k = Math.max(0, Math.min(1, t));
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

/** The world a new city of this seed, size and preset would start on (map layers only). */
export function previewWorld(seed: number, size: number, preset: MapPreset): World {
  const world = createWorld(size, size);
  generateMap(world, fork(seed >>> 0, MAPGEN_SALT), preset);
  return world;
}

/** RGBA pixels of the preview, row by row (one pixel a tile). */
export function terrainPreviewPixels(world: World, waterLevel: number): Uint8ClampedArray {
  const { width, height, elevation, road, tree } = world;
  const out = new Uint8ClampedArray(width * height * 4);
  let top = 1;
  for (const h of elevation) if (h > top) top = h;
  const at = (x: number, y: number): number => elevation[Math.max(0, Math.min(height - 1, y)) * width + Math.max(0, Math.min(width - 1, x))] ?? 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const h = elevation[i] ?? 0;
      let color: Rgb;
      if (road[i] === RoadType.Highway) color = HIGHWAY;
      else if (h < waterLevel) color = mix(SEA_SHALLOW, SEA_DEEP, (waterLevel - h) / 10);
      else {
        const t = (h - Math.max(0, waterLevel)) / Math.max(1, top - waterLevel);
        color = t < 0.5 ? mix(LOW, MID, t * 2) : mix(MID, HIGH, (t - 0.5) * 2);
        if (tree[i] !== 0) color = mix(color, TREE, 0.55);
        // Light from the north-west: a slope facing it is lighter.
        const shade = 1 + (at(x - 1, y - 1) - at(x + 1, y + 1)) * -0.025;
        color = [color[0] * shade, color[1] * shade, color[2] * shade];
      }
      out[i * 4] = color[0];
      out[i * 4 + 1] = color[1];
      out[i * 4 + 2] = color[2];
      out[i * 4 + 3] = 255;
    }
  }
  return out;
}

/** Draws the preview of a new city's map into `canvas` (sized to the map, scaled by CSS). */
export function drawTerrainPreview(canvas: HTMLCanvasElement, seed: number, size: number, preset: MapPreset): void {
  const world = previewWorld(seed, size, preset);
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) return;
  const image = context.createImageData(size, size);
  image.data.set(terrainPreviewPixels(world, BALANCE.terrain.waterLevel[preset]));
  context.putImageData(image, 0, 0);
}
