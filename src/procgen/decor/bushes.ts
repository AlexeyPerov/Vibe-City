// Bush templates: a round green clump and a flowering one. Each is ≤ 80 triangles, sits on the
// ground at the origin (no vertex below y = 0) and is about 0.15 units tall.

import type { RngState } from '../../core/rng.ts';
import type { MeshBuilder, Rgb, Vec3 } from '../mesh-data.ts';
import { hex } from '../palette.ts';
import { between, blob } from './shapes.ts';

const GREEN = { dark: hex(0x467f37), mid: hex(0x55913f), light: hex(0x68a449) } as const;
const BLOOM = { dark: hex(0x4f8a3c), mid: hex(0x5e9a44) } as const;
const PETALS: readonly Rgb[] = [hex(0xf2a0bd), hex(0xf7f3ea), hex(0xe9789e)];
/** Radial noise of bush blobs; centres are raised by it so nothing dips below the ground. */
const LUMPY = 0.1;

interface Clump {
  at: Vec3;
  r: number;
  ry: number;
}

/** Blob of radius `r` resting on the ground at (x, z). */
function clump(x: number, z: number, r: number, ry: number): Clump {
  return { at: [x, ry * (1 + LUMPY), z], r, ry };
}

/** Three overlapping green blobs (60 triangles). */
export function roundBush(b: MeshBuilder, rng: RngState): void {
  const parts: readonly [Clump, Rgb][] = [
    [clump(0, 0, 0.1, 0.07), GREEN.mid],
    [clump(0.075, 0.035, 0.066, 0.052), GREEN.dark],
    [clump(-0.062, -0.038, 0.07, 0.05), GREEN.light],
  ];
  parts.forEach(([c, color], i) => blob(b, rng, c.at, color, { r: c.r, ry: c.ry, yaw: i * 0.9, lumpy: LUMPY }));
}

/** Two blobs dotted with small pink and white blossoms (40 + 6·4 triangles). */
export function floweringBush(b: MeshBuilder, rng: RngState): void {
  const clumps: readonly [Clump, Rgb][] = [
    [clump(0, 0, 0.092, 0.068), BLOOM.mid],
    [clump(0.062, -0.04, 0.062, 0.05), BLOOM.dark],
  ];
  clumps.forEach(([c, color], i) => blob(b, rng, c.at, color, { r: c.r, ry: c.ry, yaw: 0.4 + i, lumpy: LUMPY }));
  // Blossoms on the upper half of the clumps, alternating between them.
  for (let i = 0; i < 6; i++) {
    const [c] = clumps[i % 2]!;
    const a = (i * Math.PI * 2) / 6 + between(rng, -0.3, 0.3);
    const up = between(rng, 0.35, 1.05);
    const x = c.at[0] + Math.cos(a) * Math.cos(up) * c.r * 0.92;
    const z = c.at[2] + Math.sin(a) * Math.cos(up) * c.r * 0.92;
    const y = c.at[1] + Math.sin(up) * c.ry * 0.92;
    const s = 0.013;
    b.pyramid(x - s, z - s, x + s, z + s, y - 0.004, 0.02, PETALS[i % PETALS.length]!);
  }
}
