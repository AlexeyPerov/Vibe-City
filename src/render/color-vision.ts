// Colour vision checks for the map palettes (Medium 6, P2-D59): how a colour looks to a viewer with
// protanopia, deuteranopia or tritanopia, and how far apart two colours are perceptually. Pure maths,
// no Babylon or DOM; the palette tests use it to keep every map's states apart for everyone.
//
// Simulation: Machado, Oliveira & Fernandes (2009), severity 1 — the matrices Chrome DevTools uses for
// "Emulate vision deficiencies" — applied to linear RGB. Distance: CIEDE2000 in CIELAB (D65).

/** sRGB in 0..1. */
export type Rgb = readonly [number, number, number];

export const VISIONS = ['normal', 'protanopia', 'deuteranopia', 'tritanopia'] as const;
export type Vision = (typeof VISIONS)[number];

type Matrix = readonly [Rgb, Rgb, Rgb];

const MACHADO: Readonly<Record<Exclude<Vision, 'normal'>, Matrix>> = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c: number): number => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

/** 0xRRGGBB → sRGB 0..1. */
export function rgbOf(color: number): Rgb {
  return [((color >> 16) & 0xff) / 255, ((color >> 8) & 0xff) / 255, (color & 0xff) / 255];
}

/** How `rgb` looks with the given colour vision (full dichromacy). */
export function simulate(rgb: Rgb, vision: Vision): Rgb {
  if (vision === 'normal') return rgb;
  const l = rgb.map(toLinear);
  const m = MACHADO[vision];
  const row = (r: Rgb): number => toSrgb(clamp01(r[0] * l[0]! + r[1] * l[1]! + r[2] * l[2]!));
  return [row(m[0]), row(m[1]), row(m[2])];
}

/** CIELAB (D65) of an sRGB colour. */
export function toLab(rgb: Rgb): Rgb {
  const [r, g, b] = rgb.map(toLinear) as [number, number, number];
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
  const f = (t: number): number => (t > 216 / 24389 ? Math.cbrt(t) : (841 / 108) * t + 4 / 29);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

const RAD = Math.PI / 180;

/** CIEDE2000 colour difference of two CIELAB colours (Sharma, Wu & Dalal 2005). */
export function deltaE2000(lab1: Rgb, lab2: Rgb): number {
  const [l1, a1, b1] = lab1;
  const [l2, a2, b2] = lab2;
  const c1 = Math.hypot(a1, b1);
  const c2 = Math.hypot(a2, b2);
  const cMean7 = ((c1 + c2) / 2) ** 7;
  const g = 0.5 * (1 - Math.sqrt(cMean7 / (cMean7 + 25 ** 7)));
  const ap1 = (1 + g) * a1;
  const ap2 = (1 + g) * a2;
  const cp1 = Math.hypot(ap1, b1);
  const cp2 = Math.hypot(ap2, b2);
  const hue = (b: number, a: number): number => {
    if (b === 0 && a === 0) return 0;
    const h = Math.atan2(b, a) / RAD;
    return h >= 0 ? h : h + 360;
  };
  const hp1 = hue(b1, ap1);
  const hp2 = hue(b2, ap2);
  const dL = l2 - l1;
  const dC = cp2 - cp1;
  let dh = 0;
  if (cp1 * cp2 !== 0) {
    dh = hp2 - hp1;
    if (dh > 180) dh -= 360;
    else if (dh < -180) dh += 360;
  }
  const dH = 2 * Math.sqrt(cp1 * cp2) * Math.sin((dh / 2) * RAD);
  const lMean = (l1 + l2) / 2;
  const cpMean = (cp1 + cp2) / 2;
  let hMean = hp1 + hp2;
  if (cp1 * cp2 !== 0) {
    if (Math.abs(hp1 - hp2) > 180) hMean += hMean < 360 ? 360 : -360;
    hMean /= 2;
  }
  const t =
    1 -
    0.17 * Math.cos((hMean - 30) * RAD) +
    0.24 * Math.cos(2 * hMean * RAD) +
    0.32 * Math.cos((3 * hMean + 6) * RAD) -
    0.2 * Math.cos((4 * hMean - 63) * RAD);
  const dTheta = 30 * Math.exp(-(((hMean - 275) / 25) ** 2));
  const cpMean7 = cpMean ** 7;
  const rc = 2 * Math.sqrt(cpMean7 / (cpMean7 + 25 ** 7));
  const sl = 1 + (0.015 * (lMean - 50) ** 2) / Math.sqrt(20 + (lMean - 50) ** 2);
  const sc = 1 + 0.045 * cpMean;
  const sh = 1 + 0.015 * cpMean * t;
  const rt = -Math.sin(2 * dTheta * RAD) * rc;
  return Math.sqrt((dL / sl) ** 2 + (dC / sc) ** 2 + (dH / sh) ** 2 + rt * (dC / sc) * (dH / sh));
}

/** Perceptual distance of two sRGB colours as seen with `vision`. */
export function visionDistance(a: Rgb, b: Rgb, vision: Vision): number {
  return deltaE2000(toLab(simulate(a, vision)), toLab(simulate(b, vision)));
}

/**
 * What the screen shows where the overlay paints `tint` with `alpha` over `scene`: the overlay pass
 * keeps `dim` of the scene under it (overlay-modes.ts `dimmedOver`). Blending happens on sRGB values.
 */
export function overScene(tint: Rgb, alpha: number, scene: Rgb, dim: number): Rgb {
  return [0, 1, 2].map((k) => alpha * tint[k]! + (1 - alpha) * dim * scene[k]!) as unknown as Rgb;
}

// --- Palette checks (used by the palette tests) ---------------------------------------------------

/**
 * The bars the map palettes must clear (P2-D59). Two states of one map with the same pattern stay at
 * least `MIN_STATE_DISTANCE` apart as colours (legend swatches) and `MIN_SCENE_DISTANCE` apart as what the
 * screen shows over every reference ground, in normal vision and under each simulation. A ramp keeps its
 * five legend ticks `MIN_RAMP_DISTANCE` apart pairwise, so its ends never fold onto each other (red and
 * green ends did: ΔE 7 under deuteranopia). For scale: ΔE00 ≈ 2 is a just noticeable difference.
 */
export const MIN_STATE_DISTANCE = 12;
export const MIN_SCENE_DISTANCE = 8;
export const MIN_RAMP_DISTANCE = 10;

/** What an overlay tint lies on: meadow grass (ground GRASS), light concrete and roofs, asphalt. */
export const REFERENCE_GROUNDS: readonly Rgb[] = [0x7da355, 0xb9b7ae, 0x4a4f55].map(rgbOf);

/** One state of a palette: its colour, the opacity it is drawn with and its pattern. */
export interface PaletteState {
  key: string;
  color: Rgb;
  alpha: number;
  pattern: string;
}

export interface PairDistance {
  a: string;
  b: string;
  vision: Vision;
  /** ΔE00 of the colours themselves. */
  swatch: number;
  /** Smallest ΔE00 of the colours drawn over the reference grounds. */
  scene: number;
}

/**
 * Every pair of states that share a pattern (states with different patterns are told apart by it), under
 * every vision; `dim` is the share of the scene left under the tint (the overlay's `SCENE_DIM`, 1 for the
 * plain alpha blending of the previews).
 */
export function samePatternPairs(states: readonly PaletteState[], dim: number, grounds: readonly Rgb[] = REFERENCE_GROUNDS): PairDistance[] {
  const pairs: PairDistance[] = [];
  for (let i = 0; i < states.length; i++) {
    for (let j = i + 1; j < states.length; j++) {
      const a = states[i]!;
      const b = states[j]!;
      if (a.pattern !== b.pattern) continue;
      for (const vision of VISIONS) {
        let scene = Number.POSITIVE_INFINITY;
        for (const ground of grounds) {
          scene = Math.min(scene, visionDistance(overScene(a.color, a.alpha, ground, dim), overScene(b.color, b.alpha, ground, dim), vision));
        }
        pairs.push({ a: a.key, b: b.key, vision, swatch: visionDistance(a.color, b.color, vision), scene });
      }
    }
  }
  return pairs;
}

/** The pairs that miss a bar, as readable lines (empty when the palette passes). */
export function paletteFailures(pairs: readonly PairDistance[], minSwatch = MIN_STATE_DISTANCE, minScene = MIN_SCENE_DISTANCE): string[] {
  return pairs
    .filter((p) => p.swatch < minSwatch || p.scene < minScene)
    .map((p) => `${p.a}/${p.b} ${p.vision}: ${p.swatch.toFixed(1)} / ${p.scene.toFixed(1)}`);
}
