// Street lamp template: base, pole, an arm with a brace and a luminaire with a warm plafond.
// The pole stands at the origin and the arm reaches towards -Z — the road side, like building
// fronts (D-25). About 0.33 units tall, ≤ 120 triangles.

import type { MeshBuilder, Vec3 } from '../mesh-data.ts';
import { hex, shade } from '../palette.ts';
import { face, stem } from './shapes.ts';

const METAL = hex(0x434c53);
const METAL_LIGHT = hex(0x59636b);
/** Warm light of the plafond; bright enough to read as "lit" under the shared material. */
const GLOW = hex(0xfff0bd);

/** How far the arm reaches from the pole towards -Z; the luminaire centre sits there. */
export const LAMP_ARM_REACH = 0.1;
const POLE_TOP = 0.33;
const HEAD_Y = 0.3;

export function streetLamp(b: MeshBuilder): void {
  // Foot and pole.
  b.box(-0.022, 0, -0.022, 0.022, 0.035, 0.022, METAL, { top: METAL_LIGHT });
  b.cylinder(0, 0, 0.011, 0.035, POLE_TOP, 6, METAL, { topRadius: 0.008, top: METAL_LIGHT, startAngle: Math.PI / 6 });
  // Arm and a diagonal brace under it.
  const z = -LAMP_ARM_REACH;
  b.box(-0.006, POLE_TOP - 0.014, z, 0.006, POLE_TOP - 0.002, 0.004, METAL, { top: METAL_LIGHT });
  stem(b, [0, POLE_TOP - 0.065, -0.004], [0, POLE_TOP - 0.016, -0.05], 0.004, METAL);
  // Luminaire: dark hood over a glowing plafond, closed underneath.
  b.cylinder(0, z, 0.03, HEAD_Y + 0.012, HEAD_Y + 0.03, 6, METAL, { topRadius: 0.016, top: METAL_LIGHT });
  b.cylinder(0, z, 0.022, HEAD_Y - 0.008, HEAD_Y + 0.012, 6, GLOW, { topRadius: 0.03, top: null });
  const bottom: Vec3[] = Array.from({ length: 6 }, (_, i): Vec3 => {
    const a = (i / 6) * Math.PI * 2;
    return [Math.cos(a) * 0.022, HEAD_Y - 0.008, z + Math.sin(a) * 0.022];
  });
  const centre: Vec3 = [0, HEAD_Y - 0.012, z];
  const above: Vec3 = [0, HEAD_Y + 1, z];
  for (let i = 0; i < 6; i++) face(b, bottom[i]!, bottom[(i + 1) % 6]!, centre, above, shade(GLOW, 0.92));
}
