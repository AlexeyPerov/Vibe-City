// Data overlays (T15): the modes, how each one colours a tile and what its legend shows. Pure data
// and functions (no Babylon), shared by the overlay layer (overlays.ts) and the HUD legend.
//
// Categorical modes (access, power, water) colour a tile teal / amber / vermilion; gradient modes
// (pollution, desirability) map the 0..100 layer onto a colour ramp. Tiles of the city (zoned,
// built, roads) are tinted stronger than bare land, so the city reads first. The maps of P2-11 (parks,
// the four services, waste) colour the cells and values of `core/sim/maps.ts`: a service map shows
// either the actual coverage of each building or the indicator it moves (`MapView`); police coverage is
// the strength of its field on every tile (proto-3 P3-05). The fire map's third view (P3-12) is the fire hazard:
// flammability of every building on the SC4 scale 0–255, the hotspot discs striped over it.
//
// Colour vision (P2-D59): the maps read without telling red from green. "Good" is a bluish teal and
// "bad" a vermilion, apart on the blue–yellow axis and in lightness that protanopia and deuteranopia
// keep; the states where nothing serves a tile (or a station is stopped) also carry diagonal stripes
// (`TilePattern`, drawn by `tile-pattern-plugin.ts`, shown on the legend swatches); the ramps run from
// vermilion through yellow to teal-blue instead of red to green. The colour-vision tests of
// overlay-modes.test.ts keep every map's states apart under simulated protanopia, deuteranopia and
// tritanopia (`color-vision.ts`).

import { BALANCE } from '../core/config/balance.ts';
import { HIGHWAY_NET } from '../core/rules/roads.ts';
import { unconnectedRoadNear } from '../core/sim/blockers.ts';
import { isMapKind, isServiceMap, MAP_KINDS, MapCell, viewOf, type MapData, type MapKind, type MapView } from '../core/sim/maps.ts';
import { DensityCode, RoadType, ZoneType, zoneKeyOf, type ZoneKey } from '../core/types.ts';
import { PowerCode, type World } from '../core/world/world.ts';

export type { MapKind, MapView } from '../core/sim/maps.ts';

/**
 * Overlay modes in the order the `O` key cycles through them (after `none`). `density` (P2-08): the
 * zone's colour, stronger the denser the zone, landfill brown; then the maps of P2-11 (`MAP_KINDS`).
 * `underground` (P4-02, answer B5 "b"): the view under the ground — the pipes over the watered tiles, the surface
 * dimmed (`UNDERGROUND_DIM`); proto-6 lays the subway there too. `water_pollution` (P4-04) is a data map like
 * those of P2-11 (`MAP_KINDS`), its button next to the air's.
 */
export const OVERLAY_KINDS = [
  'access',
  'power',
  'water',
  'underground',
  'pollution',
  'water_pollution',
  'desirability',
  'density',
  'parks',
  'police',
  'fire',
  'education',
  'health',
  'waste',
] as const satisfies readonly (string | MapKind)[];
export type OverlayKind = (typeof OVERLAY_KINDS)[number];
export type OverlayMode = 'none' | OverlayKind;

export function isOverlayMode(value: unknown): value is OverlayMode {
  return value === 'none' || (OVERLAY_KINDS as readonly unknown[]).includes(value);
}

/** Modes drawn from derived data of the whole city (`mapData`), not from the world's layers alone. */
export function isDataMode(mode: OverlayMode): mode is MapKind {
  return isMapKind(mode);
}

/** Modes with a coverage and a result view (the four services). */
export function hasViews(mode: OverlayMode): boolean {
  return isMapKind(mode) && isServiceMap(mode);
}

/** `O`: none → access → power → water → pollution → desirability → density → parks → … → waste → none. */
export function nextOverlayMode(mode: OverlayMode): OverlayMode {
  if (mode === 'none') return OVERLAY_KINDS[0];
  return OVERLAY_KINDS[OVERLAY_KINDS.indexOf(mode) + 1] ?? 'none';
}

/**
 * A second cue that does not rely on hue (P2-D59): `stripes` — diagonal dark stripes over the tint, on the
 * map states where nothing serves a tile or a station is stopped; `cross` — a cross-hatch, on the tiles a
 * tool refuses (previews.ts), so a refused tile over a striped map still reads as refused.
 */
export const TILE_PATTERNS = ['none', 'stripes', 'cross'] as const;
export type TilePattern = (typeof TILE_PATTERNS)[number];

/** Number of a pattern in the overlay's per-vertex `tilePattern` buffer and in the shader. */
export function patternCode(pattern: TilePattern): number {
  return TILE_PATTERNS.indexOf(pattern);
}

/**
 * Geometry of the patterns, in world units, shared by the shader and the legend swatches. The stripes run
 * at 45° on screen (`/` for `stripes`; `cross` adds `\`): along the isometric camera's view (alpha −π/4,
 * beta π/3) the line `3x + z = const` rises to the right. `PATTERN_PERIOD` world units of `3x + z` make one
 * stripe: about 3.5 stripes across a tile. `PATTERN_DUTY` of a period is ink (`CROSS_DUTY` for each of the
 * two thinner line sets of the cross); the ink keeps `1 − PATTERN_INK` of the colour under it.
 */
export const PATTERN_PERIOD = 1.6;
export const PATTERN_DUTY = 0.4;
export const CROSS_DUTY = 0.2;
export const PATTERN_INK = 0.55;

/** The pattern as CSS layers over a legend swatch: the same ink share and duty as on the map. */
export function patternCss(pattern: TilePattern): string | null {
  if (pattern === 'none') return null;
  const ink = `rgb(0 0 0 / ${PATTERN_INK})`;
  const lines = (angle: number, on: number, duty: number): string =>
    `repeating-linear-gradient(${angle}deg, ${ink} 0 ${on}px, transparent ${on}px ${on / duty}px)`;
  return pattern === 'stripes' ? lines(135, 2, PATTERN_DUTY) : `${lines(135, 1, CROSS_DUTY)}, ${lines(45, 1, CROSS_DUTY)}`;
}

/**
 * Categorical state of a tile: `good` — has it; `partial` — on the road network but without it
 * (access: the road nearby is not connected to the highway); `bad` — out of reach altogether.
 */
export type OverlayCategory = 'good' | 'partial' | 'bad';
export const OVERLAY_CATEGORIES: readonly OverlayCategory[] = ['good', 'partial', 'bad'];

/**
 * Teal, amber, vermilion (P2-D59): told apart by hue, by the blue–yellow axis that red–green colour
 * blindness keeps and by lightness; `bad` is striped as well.
 */
export const CATEGORY_COLORS: Readonly<Record<OverlayCategory, number>> = {
  good: 0x2fbfa8,
  partial: 0xffbf2e,
  bad: 0xe04a2a,
};
export const CATEGORY_PATTERNS: Readonly<Record<OverlayCategory, TilePattern>> = { good: 'none', partial: 'none', bad: 'stripes' };

/**
 * Opacity of categorical tints on tiles of the city (zone, building, road) and on bare land: land
 * out of reach stays untinted (only dimmed), so the map does not turn red around a young town.
 */
export const CITY_ALPHA = 0.6;
export const LAND_ALPHA: Readonly<Record<OverlayCategory, number>> = { good: 0.38, partial: 0.45, bad: 0 };

/** Desirability of bare land is tinted lighter than the city's (it is what R would get there). */
export const LAND_GRADIENT_SHARE = 0.65;

export interface RampStop {
  at: number;
  color: number;
  alpha: number;
}

/**
 * The top of the pollution legend: a coal plant's footprint on the SC4 scale (P3-08, BALANCE §17); the layer goes
 * on to 255 (`air.layerMax`), the legend is open there.
 */
export const POLLUTION_FULL = 200;

/**
 * Pollution 0 is no tint at all: clean land stays as it is. Darker with every step (P2-D59). The stops follow the
 * air term of desirability (`desirability.curves.air`, P3-08): yellow from its tolerance (10), vermilion where it
 * takes everything from homes (110), plum on a coal plant (200).
 */
export const POLLUTION_RAMP: readonly RampStop[] = [
  { at: 0, color: 0xfff3b0, alpha: 0 },
  { at: 1, color: 0xfff3b0, alpha: 0.3 },
  { at: 10, color: 0xffd23f, alpha: 0.52 },
  { at: 55, color: 0xf07028, alpha: 0.68 },
  { at: 110, color: 0xc22f45, alpha: 0.78 },
  { at: POLLUTION_FULL, color: 0x5e1660, alpha: 0.86 },
];

/**
 * Water pollution (P4-04), signed: the treatment plant's clean water (down to −300 on its footprint) in blues, 0
 * untinted, then the air's yellow → vermilion → plum of dirty water up to the pumps' limit (`pumpStopsAbove`, 512),
 * where a pump stops; open above. Darker with every step either way (P2-D59).
 */
export const WATER_POLLUTION_FULL = BALANCE.waterPollution.pumpStopsAbove;
export const WATER_POLLUTION_CLEAN = BALANCE.stations.water.water_treatment.strength;
export const WATER_POLLUTION_RAMP: readonly RampStop[] = [
  { at: WATER_POLLUTION_CLEAN, color: 0x1b4f9c, alpha: 0.78 },
  { at: WATER_POLLUTION_CLEAN / 2, color: 0x4f8fe0, alpha: 0.62 },
  { at: -1, color: 0xb9dcff, alpha: 0.32 },
  { at: 0, color: 0xfff3b0, alpha: 0 },
  { at: 1, color: 0xfff3b0, alpha: 0.3 },
  { at: 50, color: 0xffd23f, alpha: 0.52 },
  { at: 150, color: 0xf07028, alpha: 0.66 },
  { at: 300, color: 0xc22f45, alpha: 0.76 },
  { at: WATER_POLLUTION_FULL, color: 0x5e1660, alpha: 0.86 },
];

/** Bad → good: vermilion, orange, pale yellow, light teal, teal-blue (not red → green, P2-D59). */
const BAD = 0xc8352c;
const POOR = 0xf2853a;
const MIDDLE = 0xf6e27a;
const FINE = 0x6fcfc0;
const BEST = 0x1c7f9c;

export const DESIRABILITY_RAMP: readonly RampStop[] = [
  { at: 0, color: BAD, alpha: 0.66 },
  { at: 30, color: POOR, alpha: 0.64 },
  { at: 50, color: MIDDLE, alpha: 0.62 },
  { at: 70, color: FINE, alpha: 0.64 },
  { at: 100, color: BEST, alpha: 0.7 },
];

/** Levels of the density map: the three densities of R/C/I and the landfill (P2-08). */
export const DENSITY_LEVELS = ['low', 'medium', 'high', 'landfill'] as const;
export type DensityLevel = (typeof DENSITY_LEVELS)[number];

/**
 * Density map colours per zone: low is a pale tint, medium the zone colour (ground ZONE_COLORS), high the
 * zone colour at its deepest. The pale R is a little bluer and the pale I a little duller than a plain
 * tint, so the zones stay apart at low density for colour-blind players too (P2-D59).
 */
export const DENSITY_COLORS: Readonly<Record<ZoneKey, readonly [number, number, number]>> = {
  R: [0x6ffae2, 0x2fd08a, 0x008469],
  C: [0xa6cdf8, 0x3a8ef0, 0x1a56a8],
  I: [0xe0bf90, 0xf2a42a, 0xb86c0a],
};
/** Opacity of the density tint by level: denser reads stronger. */
export const DENSITY_ALPHA: readonly [number, number, number] = [0.5, 0.62, 0.78];
/** Landfill: a dark umber, darker than every zone tint (the lighter brown read as dense industry, P2-D59). */
export const LANDFILL_COLOR = 0x5a4636;
export const LANDFILL_ALPHA = 0.62;

/** Coverage categories of the service maps and the other categorical keys of the P2-11 maps. */
export const COVERAGE_KEYS = ['served', 'over_capacity', 'out_of_range', 'not_working', 'no_road', 'reached'] as const;
export type CoverageKey = (typeof COVERAGE_KEYS)[number];
export type MapLegendKey = CoverageKey | 'facility' | 'facility_down' | 'clean' | 'hotspot';

/**
 * Colours of the map cells (`MapCell`). Served is the teal of "good", in reach without places the amber of
 * "partial"; the states where nothing serves a building — out of reach, only stopped stations, no road — and
 * a stopped station are striped, apart by colour within the stripes. Stations are pale plates (a working one
 * plain, a stopped one striped); a building that needs none in reach is a dark teal (P2-D59).
 */
export const MAP_CELL_COLORS: Readonly<Record<MapLegendKey, number>> = {
  served: CATEGORY_COLORS.good,
  over_capacity: CATEGORY_COLORS.partial,
  out_of_range: CATEGORY_COLORS.bad,
  not_working: 0x8a5cf0,
  no_road: 0x9aa1ab,
  reached: 0x176e66,
  facility: 0xeef6ff,
  facility_down: 0xfaf3ff,
  clean: CATEGORY_COLORS.good,
  hotspot: 0xd6452c,
};
export const MAP_CELL_ALPHA: Readonly<Record<MapLegendKey, number>> = {
  served: CITY_ALPHA,
  over_capacity: 0.66,
  out_of_range: 0.66,
  not_working: 0.66,
  no_road: 0.6,
  reached: 0.55,
  facility: 0.8,
  facility_down: 0.85,
  clean: 0.28,
  hotspot: 0.42,
};
export const MAP_CELL_PATTERNS: Readonly<Record<MapLegendKey, TilePattern>> = {
  served: 'none',
  over_capacity: 'none',
  out_of_range: 'stripes',
  not_working: 'stripes',
  no_road: 'stripes',
  reached: 'none',
  facility: 'none',
  facility_down: 'stripes',
  clean: 'none',
  hotspot: 'stripes',
};
const CELL_KEY: readonly (MapLegendKey | null)[] = [
  null,
  'served',
  'over_capacity',
  'out_of_range',
  'not_working',
  'no_road',
  'reached',
  'facility',
  'facility_down',
  null,
  'clean',
  null,
  'hotspot',
];

/** Darkest end of the "more is worse" ramps (pollution, risks, waste): a deep plum. */
const WORST = 0x5e1660;

/** Risks (crime, fire risk): teal when low, vermilion and then plum when high. */
export const RISK_RAMP: readonly RampStop[] = [
  { at: 0, color: CATEGORY_COLORS.good, alpha: 0.55 },
  { at: 25, color: MIDDLE, alpha: 0.6 },
  { at: 50, color: POOR, alpha: 0.66 },
  { at: 75, color: BAD, alpha: 0.74 },
  { at: 100, color: WORST, alpha: 0.84 },
];

/** Education and health: vermilion when low, yellow at the neutral value of new homes, teal-blue when high. */
function indicatorRamp(neutral: number): readonly RampStop[] {
  return [
    { at: 0, color: BAD, alpha: 0.72 },
    { at: neutral / 2, color: POOR, alpha: 0.66 },
    { at: neutral, color: MIDDLE, alpha: 0.6 },
    { at: (neutral + 100) / 2, color: FINE, alpha: 0.64 },
    { at: 100, color: BEST, alpha: 0.7 },
  ];
}
export const EDUCATION_RAMP = indicatorRamp(BALANCE.social.neutral.education);
export const HEALTH_RAMP = indicatorRamp(BALANCE.social.neutral.health);

/** The most the parks term gives a lot: the R cap (`parks.cap`, C has 20). */
export const PARKS_FULL = Math.max(BALANCE.parks.cap.R, BALANCE.parks.cap.C);

/** The parks term, 0 … `PARKS_FULL` desirability points: pale lime to a deep blue-green, darker with every step. */
export const PARKS_RAMP: readonly RampStop[] = [
  { at: 0, color: 0xeef9c4, alpha: 0 },
  { at: 0.5, color: 0xeef9c4, alpha: 0.3 },
  { at: PARKS_FULL / 3, color: 0xb5e06a, alpha: 0.55 },
  { at: (2 * PARKS_FULL) / 3, color: 0x3a9e6e, alpha: 0.7 },
  { at: PARKS_FULL, color: 0x0d4f5a, alpha: 0.82 },
];

/** Street waste above the harmless backlog where its desirability term is full (`desirability.curves.garbage.bad`, P3-08). */
export const WASTE_FULL_EXCESS = BALANCE.desirability.curves.garbage.bad;
export const WASTE_RAMP: readonly RampStop[] = [
  { at: 0, color: 0xffd23f, alpha: 0.55 },
  { at: WASTE_FULL_EXCESS / 3, color: 0xf07028, alpha: 0.68 },
  { at: (2 * WASTE_FULL_EXCESS) / 3, color: 0xc22f45, alpha: 0.78 },
  { at: WASTE_FULL_EXCESS, color: WORST, alpha: 0.86 },
];
/**
 * Police strength (proto-3 P3-05, the coverage view of the police map): untinted without police, pale blue
 * to a deep indigo, darker with every step; full from `crime.suppression.full`, where police prevents the
 * most it can (the scale is open above).
 */
const POLICE_FULL = BALANCE.crime.suppression.full;
export const POLICE_RAMP: readonly RampStop[] = [
  { at: 0, color: 0xe3ecff, alpha: 0 },
  { at: 1, color: 0xe3ecff, alpha: 0.3 },
  { at: POLICE_FULL / 3, color: 0x9dbcff, alpha: 0.5 },
  { at: (2 * POLICE_FULL) / 3, color: 0x4f7be8, alpha: 0.66 },
  { at: POLICE_FULL, color: 0x1d2f86, alpha: 0.8 },
];
/**
 * Fire strength (proto-3 P3-06, the coverage view of the fire map): untinted without fire cover, pale aqua
 * to a deep teal, darker with every step; full from `fire.extinguish.full`, where a station puts out the
 * most fires it can (the scale is open above). Fire cover (`fire.covered`, the edge of a station) is half of it.
 */
const FIRE_FULL = BALANCE.fire.extinguish.full;
export const FIRE_FIELD_RAMP: readonly RampStop[] = [
  { at: 0, color: 0xdff6f1, alpha: 0 },
  { at: 1, color: 0xdff6f1, alpha: 0.3 },
  { at: FIRE_FULL / 3, color: 0x4fb8a8, alpha: 0.5 },
  { at: (2 * FIRE_FULL) / 3, color: 0x237a7a, alpha: 0.66 },
  { at: FIRE_FULL, color: 0x0b3a52, alpha: 0.8 },
];

/** Flammability scale of SC4 (BALANCE §19): 0–255, hot — counted for hotspots — from `fire.hotspot.threshold`. */
export const FLAMMABILITY_FULL = BALANCE.fire.max;
const HOT = BALANCE.fire.hotspot.threshold;
/**
 * Flammability (P3-12, the hazard view of the fire map): pale straw for buildings that hardly burn, amber where a
 * building turns hot (54, the stop before it is a tuned 45: the most flammable home), vermilion, plum at the top of the scale — darker with every step (P2-D59), like the
 * other "more is worse" ramps. Every finished building is tinted: none is unburnable.
 */
export const FLAMMABILITY_RAMP: readonly RampStop[] = [
  { at: 0, color: 0xfff6d8, alpha: 0.3 },
  // Homes and shops (35–45, BALANCE §19) stay a pale straw; a step to amber marks the hot buildings.
  { at: HOT - 9, color: 0xfbe3a0, alpha: 0.42 },
  { at: HOT, color: 0xffb52e, alpha: 0.62 },
  { at: 128, color: 0xe0532a, alpha: 0.74 },
  { at: FLAMMABILITY_FULL, color: WORST, alpha: 0.86 },
];

/** Landfill fill, percent (the steps of the landfill drawing: 25 / 60 / 100%, P2-D23). */
export const LANDFILL_RAMP: readonly RampStop[] = [
  { at: 0, color: 0xe8d9b0, alpha: 0.55 },
  { at: 25, color: 0xc9a86a, alpha: 0.62 },
  { at: 60, color: 0x9a7238, alpha: 0.72 },
  { at: 100, color: 0x5e3b14, alpha: 0.82 },
];

/** The pipes of the Underground view (P4-02): whole and broken (a burst, P4-05). */
export type PipeLegendKey = 'pipe' | 'pipe_broken';
export const PIPE_COLOR = 0x2a4fd0;
export const PIPE_BROKEN_COLOR = 0xe04a2a;
export const PIPE_ALPHA = 0.9;
/** What is left of the surface under an untinted tile of the Underground view: the city steps far back. */
export const UNDERGROUND_DIM = 0.35;

/** A legend entry: `key` is a category, a density level, a map key or a pipe, labelled by i18n. */
export interface LegendItem {
  key: OverlayCategory | DensityLevel | MapLegendKey | PipeLegendKey;
  color: string;
  /** The pattern the map draws over the colour (P2-D59); the swatch shows it too. */
  pattern: TilePattern;
}

/** Scales of the legends; i18n names each with its unit. */
export type ScaleKey =
  | 'pollution'
  | 'desirability'
  | 'parks'
  | 'police'
  | 'crime'
  | 'fireStrength'
  | 'flammability'
  | 'fire'
  | 'education'
  | 'health'
  | 'waste'
  | 'landfill'
  | 'waterPollution';

export interface LegendScale {
  kind: 'scale';
  key: ScaleKey;
  stops: readonly { at: number; color: string }[];
  min: number;
  max: number;
  /** Tick values under the bar (in the scale's unit). */
  ticks: readonly number[];
  /** Values above `max` show as `max` (an open end: "15+"). */
  open: boolean;
}

export interface LegendCategories {
  kind: 'categories';
  items: readonly LegendItem[];
}

export type LegendSection = LegendScale | LegendCategories;

/** What the HUD legend draws for a mode: one or more sections (labels come from i18n). */
export interface OverlayLegend {
  sections: readonly LegendSection[];
}

export function cssColor(color: number): string {
  return `#${color.toString(16).padStart(6, '0')}`;
}

function scale(key: ScaleKey, ramp: readonly RampStop[], max: number, open = false, middle = max / 2): LegendScale {
  // A ramp that starts untinted (pollution, parks) shows from its first visible stop.
  const stops = (ramp[0]!.alpha === 0 ? ramp.slice(1) : ramp).map((s) => ({ at: (s.at / max) * 100, color: cssColor(s.color) }));
  return { kind: 'scale', key, stops, min: 0, max, ticks: [0, middle, max], open };
}

/**
 * A legend scale over a signed range (water pollution: cleaned below 0, polluted above), 0 in the middle of the bar:
 * `min`..0 on its left half, 0..`max` on its right one, so the three ticks `min`, 0, `max` stand where they read.
 */
function signedScale(key: ScaleKey, ramp: readonly RampStop[], min: number, max: number): LegendScale {
  const at = (v: number): number => (v < 0 ? 50 * (1 - v / min) : 50 + (50 * v) / max);
  const stops = ramp.filter((s) => s.alpha > 0).map((s) => ({ at: at(s.at), color: cssColor(s.color) }));
  return { kind: 'scale', key, stops, min, max, ticks: [min, 0, max], open: true };
}

function items(keys: readonly MapLegendKey[]): LegendCategories {
  return { kind: 'categories', items: keys.map((key) => ({ key, color: cssColor(MAP_CELL_COLORS[key]), pattern: MAP_CELL_PATTERNS[key] })) };
}

/** The ramp of a map's values (`result` view of the services, the police and fire fields' coverage view, fire hazard, parks, waste). */
function mapRamp(kind: MapKind, view: MapView): readonly RampStop[] {
  switch (kind) {
    case 'police':
      return view === 'coverage' ? POLICE_RAMP : RISK_RAMP;
    case 'fire':
      return view === 'coverage' ? FIRE_FIELD_RAMP : view === 'hazard' ? FLAMMABILITY_RAMP : RISK_RAMP;
    case 'education':
      return EDUCATION_RAMP;
    case 'health':
      return HEALTH_RAMP;
    case 'parks':
      return PARKS_RAMP;
    case 'waste':
      return WASTE_RAMP;
    case 'water_pollution':
      return WATER_POLLUTION_RAMP;
  }
}

/**
 * What the HUD legend draws for a mode (labels come from i18n); `view` matters for service maps only (a view the
 * map lacks falls back to coverage, `viewOf`).
 */
export function overlayLegend(mode: OverlayKind, chosen: MapView = 'coverage'): OverlayLegend {
  const view = isMapKind(mode) ? viewOf(mode, chosen) : chosen;
  if (mode === 'pollution' || mode === 'desirability') {
    return { sections: [mode === 'pollution' ? scale(mode, POLLUTION_RAMP, POLLUTION_FULL, true) : scale(mode, DESIRABILITY_RAMP, 100)] };
  }
  if (mode === 'underground') {
    // The pipes, then what they water: teal with water, amber in reach without it (a shrunk radius, no pump).
    return {
      sections: [
        {
          kind: 'categories',
          items: [
            { key: 'pipe', color: cssColor(PIPE_COLOR), pattern: 'none' },
            { key: 'pipe_broken', color: cssColor(PIPE_BROKEN_COLOR), pattern: 'stripes' },
            { key: 'good', color: cssColor(CATEGORY_COLORS.good), pattern: 'none' },
            { key: 'partial', color: cssColor(CATEGORY_COLORS.partial), pattern: 'none' },
          ],
        },
      ],
    };
  }
  if (mode === 'density') {
    // Swatches in the residential hue; the hint says the hue follows the zone.
    const list: LegendItem[] = DENSITY_COLORS.R.map((color, k) => ({ key: DENSITY_LEVELS[k]!, color: cssColor(color), pattern: 'none' }));
    list.push({ key: 'landfill', color: cssColor(LANDFILL_COLOR), pattern: 'none' });
    return { sections: [{ kind: 'categories', items: list }] };
  }
  if (isMapKind(mode)) {
    if (isServiceMap(mode)) {
      // Police and fire have no places (P3-05, P3-06): their coverage is the strength of their field.
      if (view === 'coverage' && mode === 'police') return { sections: [scale('police', POLICE_RAMP, POLICE_FULL, true), items(['facility', 'facility_down'])] };
      if (view === 'coverage' && mode === 'fire') return { sections: [scale('fireStrength', FIRE_FIELD_RAMP, FIRE_FULL, true), items(['facility', 'facility_down'])] };
      // Fire hazard (P3-12): flammability of the buildings, the hotspot discs striped, the stations.
      if (view === 'hazard') return { sections: [scale('flammability', FLAMMABILITY_RAMP, FLAMMABILITY_FULL, false, 128), items(['hotspot', 'facility', 'facility_down'])] };
      if (view === 'coverage') return { sections: [items([...COVERAGE_KEYS, 'facility', 'facility_down'])] };
      const key: ScaleKey = mode === 'police' ? 'crime' : mode;
      return { sections: [scale(key, mapRamp(mode, view), 100), items(['facility', 'facility_down'])] };
    }
    if (mode === 'parks') return { sections: [scale('parks', PARKS_RAMP, PARKS_FULL), items(['facility', 'facility_down'])] };
    if (mode === 'water_pollution') {
      return {
        sections: [
          signedScale('waterPollution', WATER_POLLUTION_RAMP, WATER_POLLUTION_CLEAN, WATER_POLLUTION_FULL),
          items(['facility', 'facility_down']),
        ],
      };
    }
    return {
      sections: [scale('waste', WASTE_RAMP, WASTE_FULL_EXCESS, true), items(['clean']), scale('landfill', LANDFILL_RAMP, 100), items(['facility', 'facility_down'])],
    };
  }
  return {
    sections: [
      {
        kind: 'categories',
        items: OVERLAY_CATEGORIES.map((category) => ({ key: category, color: cssColor(CATEGORY_COLORS[category]), pattern: CATEGORY_PATTERNS[category] })),
      },
    ],
  };
}

/**
 * RGBA of the density map on tile i into out[o..o+3]: an R/C/I tile — empty or built — in its zone's
 * colour at its density level, landfill umber, anything else untinted. No pattern.
 */
export function densityTileColor(world: World, i: number, out: Float32Array, o: number): number {
  const zone = world.zone[i] ?? ZoneType.None;
  const key = zoneKeyOf(zone);
  if (key) {
    const code = world.density[i] ?? DensityCode.low;
    const level = code === DensityCode.high ? 2 : code === DensityCode.medium ? 1 : 0;
    writeRgb(DENSITY_COLORS[key][level]!, out, o);
    out[o + 3] = DENSITY_ALPHA[level]!;
    return NO_PATTERN;
  }
  writeRgb(LANDFILL_COLOR, out, o);
  out[o + 3] = zone === ZoneType.Landfill ? LANDFILL_ALPHA : 0;
  return NO_PATTERN;
}

/** Categorical state of tile (x, y) for access, power or water. */
export function tileCategory(mode: 'access' | 'power' | 'water', world: World, x: number, y: number): OverlayCategory {
  const i = y * world.width + x;
  if (mode === 'access') {
    if (world.road[i] !== RoadType.None) return world.roadNet[i] === HIGHWAY_NET ? 'good' : 'partial';
    if (world.access[i] === 1) return 'good';
    return unconnectedRoadNear(world, { x, y, w: 1, h: 1 }) ? 'partial' : 'bad';
  }
  // The layer says it (`PowerCode` P4-01, `WaterCode` P4-02): power or water there, or a powered grid / a working
  // network with some to spare within reach; in reach but none for it (no spare, a rolling blackout, a shrunk radius,
  // a network without a pump); nothing within reach.
  const code = world[mode][i];
  return code === PowerCode.On ? 'good' : code === PowerCode.Short ? 'partial' : 'bad';
}

/**
 * RGBA of tile i of the Underground view (P4-02) into out[o..o+3]: a pipe in its colour (a broken one striped), else
 * the water layer as the water map shows it, untinted out of reach. Returns the pattern code.
 */
export function undergroundTileColor(world: World, i: number, out: Float32Array, o: number): number {
  const pipe = world.pipe[i] ?? 0;
  if (pipe !== 0) {
    writeRgb(pipe === 1 ? PIPE_COLOR : PIPE_BROKEN_COLOR, out, o);
    out[o + 3] = PIPE_ALPHA;
    return pipe === 1 ? NO_PATTERN : CATEGORY_PATTERN_CODES.bad;
  }
  const code = world.water[i];
  if (code !== PowerCode.On && code !== PowerCode.Short) {
    out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 0;
    return NO_PATTERN;
  }
  const category: OverlayCategory = code === PowerCode.On ? 'good' : 'partial';
  writeRgb(CATEGORY_COLORS[category], out, o);
  out[o + 3] = isCityTile(world, i) ? CITY_ALPHA : LAND_ALPHA[category];
  return NO_PATTERN;
}

/** Writes 0..1 RGB of a 0xRRGGBB colour to out[o..o+2]. */
function writeRgb(color: number, out: Float32Array, o: number): void {
  out[o] = ((color >> 16) & 0xff) / 255;
  out[o + 1] = ((color >> 8) & 0xff) / 255;
  out[o + 2] = (color & 0xff) / 255;
}

/** RGBA of `value` on a ramp (linear between stops, clamped) into out[o..o+3]. */
export function rampColor(ramp: readonly RampStop[], value: number, out: Float32Array, o: number): void {
  const first = ramp[0]!;
  const last = ramp[ramp.length - 1]!;
  if (value <= first.at || value >= last.at) {
    const s = value <= first.at ? first : last;
    writeRgb(s.color, out, o);
    out[o + 3] = s.alpha;
    return;
  }
  let k = 1;
  while (k < ramp.length - 1 && ramp[k]!.at < value) k++;
  const a = ramp[k - 1]!;
  const b = ramp[k]!;
  const t = (value - a.at) / (b.at - a.at);
  const channel = (shift: number): number => {
    const ca = (a.color >> shift) & 0xff;
    const cb = (b.color >> shift) & 0xff;
    return (ca + (cb - ca) * t) / 255;
  };
  out[o] = channel(16);
  out[o + 1] = channel(8);
  out[o + 2] = channel(0);
  out[o + 3] = a.alpha + (b.alpha - a.alpha) * t;
}

/** Whether the tile belongs to the city (zoned, built or a road): such tiles get the stronger tint. */
export function isCityTile(world: World, i: number): boolean {
  return world.zone[i] !== 0 || world.building[i] !== 0 || world.road[i] !== RoadType.None;
}

const NO_PATTERN = 0;
const CATEGORY_PATTERN_CODES: Readonly<Record<OverlayCategory, number>> = {
  good: patternCode(CATEGORY_PATTERNS.good),
  partial: patternCode(CATEGORY_PATTERNS.partial),
  bad: patternCode(CATEGORY_PATTERNS.bad),
};
const CELL_PATTERN_CODES: readonly number[] = CELL_KEY.map((key) => (key ? patternCode(MAP_CELL_PATTERNS[key]) : NO_PATTERN));
const HOT_PATTERN = patternCode(MAP_CELL_PATTERNS.hotspot);

/**
 * RGBA of tile i of a P2-11 map into out[o..o+3]: its cell's colour, or its value on the map's ramp
 * (landfill tiles on the fill ramp). Untinted without data. Returns the cell's pattern code.
 */
export function mapTileColor(data: MapData | null, world: World, i: number, out: Float32Array, o: number): number {
  const cell = data ? (data.cells[i] ?? MapCell.none) : MapCell.none;
  if (!data || cell === MapCell.none) {
    out[o + 3] = 0;
    return NO_PATTERN;
  }
  const value = data.values[i] ?? 0;
  if (cell === MapCell.landfill) {
    rampColor(LANDFILL_RAMP, value, out, o);
    return NO_PATTERN;
  }
  if (cell === MapCell.value) {
    rampColor(mapRamp(data.kind, data.view), value, out, o);
    // The park term and the police and fire fields on bare land are what a lot would get there: lighter, like desirability.
    const field = data.kind === 'parks' || ((data.kind === 'police' || data.kind === 'fire') && data.view === 'coverage');
    if (field && !isCityTile(world, i)) out[o + 3] = (out[o + 3] ?? 0) * LAND_GRADIENT_SHARE;
    // A building inside a hotspot's disc keeps its flammability colour under the hotspot's stripes.
    return data.hot?.[i] === 1 ? HOT_PATTERN : NO_PATTERN;
  }
  const key = CELL_KEY[cell];
  if (!key) {
    out[o + 3] = 0;
    return NO_PATTERN;
  }
  writeRgb(MAP_CELL_COLORS[key], out, o);
  out[o + 3] = MAP_CELL_ALPHA[key];
  return CELL_PATTERN_CODES[cell] ?? NO_PATTERN;
}

/**
 * RGBA (0..1) of tile (x, y) under `mode` into out[o..o+3]; the P2-11 maps read `data`. Returns the code of
 * the pattern drawn over it (`patternCode`, 0 for none); an untinted tile never has one.
 */
export function overlayTileColor(
  mode: OverlayKind,
  world: World,
  x: number,
  y: number,
  out: Float32Array,
  o: number,
  data: MapData | null = null,
): number {
  const i = y * world.width + x;
  if (isMapKind(mode)) return mapTileColor(data && data.kind === mode ? data : null, world, i, out, o);
  if (mode === 'density') return densityTileColor(world, i, out, o);
  if (mode === 'underground') return undergroundTileColor(world, i, out, o);
  if (mode === 'pollution') {
    rampColor(POLLUTION_RAMP, world.pollution[i] ?? 0, out, o);
    return NO_PATTERN;
  }
  if (mode === 'desirability') {
    rampColor(DESIRABILITY_RAMP, world.desirability[i] ?? 0, out, o);
    // Roads are not lots: their value means nothing, and untinted they outline the blocks.
    if (world.road[i] !== RoadType.None) out[o + 3] = 0;
    else if (!isCityTile(world, i)) out[o + 3] = (out[o + 3] ?? 0) * LAND_GRADIENT_SHARE;
    return NO_PATTERN;
  }
  const category = tileCategory(mode, world, x, y);
  writeRgb(CATEGORY_COLORS[category], out, o);
  const alpha = isCityTile(world, i) ? CITY_ALPHA : LAND_ALPHA[category];
  out[o + 3] = alpha;
  // Bare land out of reach stays untinted (only dimmed), so it gets no stripes either.
  return alpha > 0 ? CATEGORY_PATTERN_CODES[category] : NO_PATTERN;
}

/** What is left of the scene under an untinted overlay tile: the city steps back while an overlay is on. */
export const SCENE_DIM = 0.7;

/**
 * Turns a straight RGBA tint at out[o..o+3] into what the premultiplied pass needs so that the
 * screen shows `alpha · tint + (1 − alpha) · dim · scene`: the shader writes `rgb · a'` and the
 * blend keeps `(1 − a')` of the scene, so `a' = 1 − (1 − alpha) · dim` and `rgb = alpha · tint / a'`.
 */
export function dimmedOver(out: Float32Array, o: number, dim: number): void {
  const alpha = out[o + 3] ?? 0;
  const a = 1 - (1 - alpha) * dim;
  const k = a > 0 ? alpha / a : 0;
  out[o] = (out[o] ?? 0) * k;
  out[o + 1] = (out[o + 1] ?? 0) * k;
  out[o + 2] = (out[o + 2] ?? 0) * k;
  out[o + 3] = a;
}
