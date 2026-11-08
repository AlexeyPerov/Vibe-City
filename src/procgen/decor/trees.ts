// Tree templates (GAME_DESIGN §13): round deciduous, spruce, poplar and a multi-stem shrub tree.
// Each stands on its trunk at the origin, y = 0 is the ground, 0.4-0.9 units tall, ≤ 250 triangles.
// Two or three greens per tree are baked into vertex colours; instances add rotation and scale.

import type { RngState } from '../../core/rng.ts';
import type { MeshBuilder, Rgb } from '../mesh-data.ts';
import { COMMON, hex } from '../palette.ts';
import { between, blob, coneTier, stem } from './shapes.ts';

/** Greens of the broadleaf crowns: the yard trees of T09 use the same family (`COMMON.leaves`). */
const BROADLEAF = { dark: hex(0x4c8c3f), mid: hex(0x5d9e45), light: hex(0x72b04d) } as const;
const CONIFER = { dark: hex(0x376b45), mid: hex(0x427a4c), light: hex(0x4f8a55) } as const;
const POPLAR = { dark: hex(0x4f8f42), mid: hex(0x5f9f48), light: hex(0x76b452) } as const;
const SHRUB = { dark: hex(0x679e45), mid: hex(0x7aae4c), light: hex(0x8fbd56) } as const;
const BARK = COMMON.trunk;
const BARK_DARK = hex(0x5f4630);

/** Round broadleaf tree: a crown of five flattened blobs on a forked trunk (~0.66 tall). */
export function deciduousTree(b: MeshBuilder, rng: RngState): void {
  b.cylinder(0, 0, 0.034, 0, 0.32, 5, BARK, { topRadius: 0.022, top: null, startAngle: 0.4 });
  stem(b, [0.004, 0.18, 0.002], [0.075, 0.31, 0.035], 0.01, BARK);
  blob(b, rng, [0, 0.41, 0], BROADLEAF.mid, { r: 0.18, ry: 0.15, yaw: 0.3 });
  const turn = between(rng, 0, Math.PI * 2);
  const sides = [BROADLEAF.dark, BROADLEAF.mid, BROADLEAF.dark] as const;
  sides.forEach((color, i) => {
    const a = turn + (i * Math.PI * 2) / 3 + between(rng, -0.25, 0.25);
    const d = between(rng, 0.1, 0.12);
    blob(b, rng, [Math.cos(a) * d, between(rng, 0.36, 0.42), Math.sin(a) * d], color, {
      r: between(rng, 0.125, 0.14),
      ry: 0.11,
      yaw: a,
    });
  });
  blob(b, rng, [between(rng, -0.02, 0.02), 0.53, between(rng, -0.02, 0.02)], BROADLEAF.light, { r: 0.13, ry: 0.1, yaw: 1.1 });
}

/** Spruce: three ragged cone tiers on a short dark trunk (~0.8 tall). */
export function spruceTree(b: MeshBuilder, rng: RngState): void {
  b.cylinder(0, 0, 0.03, 0, 0.16, 5, BARK_DARK, { topRadius: 0.024, top: null });
  const tiers: readonly [number, number, number, Rgb][] = [
    [0.2, 0.11, 0.46, CONIFER.dark],
    [0.155, 0.3, 0.63, CONIFER.mid],
    [0.108, 0.48, 0.8, CONIFER.light],
  ];
  tiers.forEach(([r, y0, y1, color], i) => {
    coneTier(b, rng, 0, 0, r, y0, y1, 8, color, { yaw: i * 0.4 + between(rng, 0, 0.3), droop: 0.025 });
  });
}

/** Lombardy poplar: a tall narrow crown with a smaller lobe at the side (~0.78 tall). */
export function poplarTree(b: MeshBuilder, rng: RngState): void {
  b.cylinder(0, 0, 0.026, 0, 0.22, 5, BARK, { topRadius: 0.018, top: null, startAngle: 1 });
  blob(b, rng, [0, 0.44, 0], POPLAR.mid, { r: 0.115, ry: 0.27, yaw: 0.2, lumpy: 0.08, underside: 0.18 });
  blob(b, rng, [0.045, 0.33, 0.03], POPLAR.dark, { r: 0.085, ry: 0.14, yaw: 0.9, lumpy: 0.08 });
  blob(b, rng, [0.008, 0.645, -0.006], POPLAR.light, { r: 0.074, ry: 0.12, yaw: 0.5, lumpy: 0.06 });
}

/** Shrub tree: a few leaning stems under a low, wide, light-green crown (~0.48 tall). */
export function shrubTree(b: MeshBuilder, rng: RngState): void {
  const turn = between(rng, 0, Math.PI * 2);
  for (let i = 0; i < 3; i++) {
    const a = turn + (i * Math.PI * 2) / 3;
    const foot: [number, number, number] = [Math.cos(a) * 0.025, 0, Math.sin(a) * 0.025];
    stem(b, foot, [Math.cos(a) * 0.1, 0.25, Math.sin(a) * 0.1], 0.011, BARK);
  }
  const colors = [SHRUB.dark, SHRUB.mid, SHRUB.dark, SHRUB.mid] as const;
  colors.forEach((color, i) => {
    const a = turn + Math.PI / 3 + (i * Math.PI) / 2 + between(rng, -0.2, 0.2);
    const d = between(rng, 0.1, 0.12);
    blob(b, rng, [Math.cos(a) * d, between(rng, 0.27, 0.32), Math.sin(a) * d], color, {
      r: between(rng, 0.12, 0.135),
      ry: between(rng, 0.09, 0.11),
      yaw: a,
    });
  });
  blob(b, rng, [0, 0.37, 0], SHRUB.light, { r: 0.12, ry: 0.09, yaw: 0.7 });
}
