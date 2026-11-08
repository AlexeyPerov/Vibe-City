// Road and highway pieces (GAME_DESIGN §3, §13): which piece a road tile shows, picked from its
// `roadMask`, and the piece geometry in tile-local coordinates [0, 1]² (pure MeshData, no Babylon).
//
// - A piece is drawn in its canonical orientation (`CANONICAL_MASK`) and turned by `rotation` quarter
//   turns about the tile centre in the sense of `MeshBuilder.rotateY` / Babylon `rotation.y`
//   (+Z turns to +X), so a connection to the north turns west: N → W → S → E (`rotateMask`).
// - Heights: asphalt lies at y = 0, flush with the grass and the highway, so pieces join without
//   seams; paint is lifted by `ROAD.paint`; sidewalks are slabs up to `ROAD.sidewalkTop`, below the
//   grid (0.012), the tool previews and the hover frame, which therefore stay visible over roads.
// - Sidewalks follow the mask, not the piece name: every closed side gets a sidewalk, two closed
//   sides meeting at a corner get a rounded curb, two open sides leave a square corner island.
//   Open sides of every piece share one profile (sidewalk, roadway, sidewalk), so neighbours line up.

import { RoadMask } from '../../core/rules/roads.ts';
import type { MeshData } from '../../procgen/mesh-data.ts';
import { COMMON, hex } from '../../procgen/palette.ts';
import { TileWriter } from './tile-writer.ts';

export type RoadPieceKind = 'single' | 'end' | 'straight' | 'corner' | 'tee' | 'cross';
export type QuarterTurns = 0 | 1 | 2 | 3;

export interface RoadPiece {
  readonly piece: RoadPieceKind;
  /** Quarter turns of the canonical piece about the tile centre (`MeshBuilder.rotateY` sense). */
  readonly rotation: QuarterTurns;
}

const { N, E, S, W } = RoadMask;
const ALL = N | E | S | W;

/** Connections of each piece before rotation. The tee is closed to the east, the end open to the north. */
export const CANONICAL_MASK: Readonly<Record<RoadPieceKind, number>> = {
  single: 0,
  end: N,
  straight: N | S,
  corner: N | E,
  tee: N | S | W,
  cross: ALL,
};

/** Road cross-section, tile units. */
export const ROAD = {
  /** Sidewalk width from the tile edge, curb included; street lamps (T10) stand 0.07 in. */
  sidewalk: 0.15,
  /** Light curb strip on top of the sidewalk, along the roadway. */
  curb: 0.022,
  /** Top of the sidewalk slabs (asphalt is at 0); below the grid lines (0.012). */
  sidewalkTop: 0.01,
  /** Lift of road paint over the asphalt (enough depth separation, no visible gap). */
  paint: 0.003,
  /** Curb radius where two closed sides meet: the outside of a turn, dead ends. */
  fillet: 0.12,
  /** Width of painted lines. */
  line: 0.018,
} as const;

/** Highway cross-section, tile units: lanes run the full tile width, there are no sidewalks. */
export const HIGHWAY = {
  /** Light shoulder along each edge (wide enough for a lamp pole at 0.07). */
  shoulder: 0.08,
  /** Half width of the raised median. */
  medianHalf: 0.035,
  medianTop: 0.014,
} as const;

export const ROAD_COLORS = {
  asphalt: COMMON.asphalt,
  paving: hex(0xbcb7ac),
  curb: hex(0xdedad1),
  paint: COMMON.paint,
  highwayAsphalt: hex(0x4f5258),
  shoulder: hex(0x8f8d86),
  median: COMMON.concrete,
  medianTop: hex(0xcfcbc1),
  /** Lines along the highway median. */
  innerLine: hex(0xe3c35a),
} as const;

/** Mask turned by `quarterTurns` in the sense of `MeshBuilder.rotateY`: N → W → S → E → N. */
export function rotateMask(mask: number, quarterTurns: number): number {
  let m = mask & ALL;
  const k = ((Math.round(quarterTurns) % 4) + 4) % 4;
  for (let i = 0; i < k; i++) m = (m >> 1) | ((m & N) << 3);
  return m;
}

function bitCount(mask: number): number {
  let n = 0;
  for (let m = mask & ALL; m; m &= m - 1) n++;
  return n;
}

function turnsTo(piece: RoadPieceKind, mask: number): RoadPiece {
  for (let k = 0; k < 4; k++) {
    if (rotateMask(CANONICAL_MASK[piece], k) === mask) return { piece, rotation: k as QuarterTurns };
  }
  throw new Error(`No rotation of "${piece}" gives mask ${mask}`);
}

/** Piece and rotation of an ordinary road tile from its 4-bit `roadMask` (N = 1, E = 2, S = 4, W = 8). */
export function roadPieceFor(mask: number): RoadPiece {
  const m = mask & ALL;
  const count = bitCount(m);
  if (count === 0) return { piece: 'single', rotation: 0 };
  if (count === 1) return turnsTo('end', m);
  if (count === 2) return turnsTo(m === (N | S) || m === (E | W) ? 'straight' : 'corner', m);
  return count === 3 ? turnsTo('tee', m) : { piece: 'cross', rotation: 0 };
}

/**
 * Piece of a highway tile. The highway always continues along its axis (`alongX`: lanes run east-west),
 * so only side roads count: none → straight, one → tee, both → cross. Canonical lanes run north-south.
 */
export function highwayPieceFor(mask: number, alongX: boolean): RoadPiece {
  const through = alongX ? E | W : N | S;
  const sides = mask & ALL & ~through;
  const axis: QuarterTurns = alongX ? 1 : 0;
  if (sides === 0) return { piece: 'straight', rotation: axis };
  if (sides === (ALL & ~through)) return { piece: 'cross', rotation: axis };
  return turnsTo('tee', through | sides);
}

// --- ordinary road ---------------------------------------------------------------------------

const SW = ROAD.sidewalk;
const CURB_IN = ROAD.sidewalk - ROAD.curb;
/** Side of the square a rounded curb occupies in its corner. */
const FILLET_BLOCK = ROAD.sidewalk + ROAD.fillet;
const FILLET_STEPS = 5;

/** Ordinary road piece in tile-local coordinates [0, 1]², turned by its rotation. */
export function buildRoadPiece({ piece, rotation }: RoadPiece): MeshData {
  const t = new TileWriter();
  t.turned(rotation, () => {
    const mask = CANONICAL_MASK[piece];
    const junction = bitCount(mask) >= 3;
    t.flat(0, 0, 1, 1, 0, ROAD_COLORS.asphalt);
    for (let k = 0; k < 4; k++) {
      // Frame k: its north side is `side`, its north-west corner is `corner`.
      const side = rotateMask(N, k);
      const corner = rotateMask(N | W, k);
      const next = rotateMask(N | E, k);
      t.turned(k, () => {
        if (!(mask & side)) sidewalk(t, (mask & corner) === 0 ? FILLET_BLOCK : 0, (mask & next) === 0 ? 1 - FILLET_BLOCK : 1);
        if ((mask & corner) === 0) roundedCorner(t);
        else if ((mask & corner) === corner) cornerIsland(t);
        if (junction && (mask & side) !== 0) zebra(t);
      });
    }
    centreLine(t, piece);
  });
  return t.b.build();
}

/** Sidewalk along the north edge from u = u0 to u1, curb towards the roadway. */
function sidewalk(t: TileWriter, u0: number, u1: number): void {
  const h = ROAD.sidewalkTop;
  const { paving, curb } = ROAD_COLORS;
  t.flat(u0, 0, u1, CURB_IN, h, paving).flat(u0, CURB_IN, u1, SW, h, curb);
  t.wall([u0, SW], [u1, SW], 0, h, curb, [0, 1]).wall([u0, 0], [u1, 0], 0, h, paving, [0, -1]);
  // Ends on the tile edge may face a lower neighbour (a highway): close them.
  if (u0 === 0) t.wall([0, 0], [0, SW], 0, h, paving, [-1, 0]);
  if (u1 === 1) t.wall([1, 0], [1, SW], 0, h, paving, [1, 0]);
}

/** Square sidewalk island in the north-west corner between two open sides. */
function cornerIsland(t: TileWriter): void {
  const h = ROAD.sidewalkTop;
  const { paving, curb } = ROAD_COLORS;
  t.flat(0, 0, CURB_IN, CURB_IN, h, paving).flat(CURB_IN, 0, SW, SW, h, curb).flat(0, CURB_IN, CURB_IN, SW, h, curb);
  t.wall([SW, 0], [SW, SW], 0, h, curb, [1, 0]).wall([0, SW], [SW, SW], 0, h, curb, [0, 1]);
  t.wall([0, 0], [SW, 0], 0, h, paving, [0, -1]).wall([0, 0], [0, SW], 0, h, paving, [-1, 0]);
}

/** Rounded curb in the north-west corner between two closed sides (fills [0, FILLET_BLOCK]²). */
function roundedCorner(t: TileWriter): void {
  const h = ROAD.sidewalkTop;
  const { paving, curb } = ROAD_COLORS;
  const c = FILLET_BLOCK;
  const r = ROAD.fillet;
  const outer = r + ROAD.curb;
  const at = (radius: number, i: number): [number, number] => {
    const a = (Math.PI / 2) * (1 - i / FILLET_STEPS); // from the north sidewalk to the west one
    return [c - radius * Math.cos(a), c - radius * Math.sin(a)];
  };
  // Paving: a fan from the tile corner over the arc (the region is star-shaped from there).
  const rim: [number, number][] = [[c, 0]];
  for (let i = 0; i <= FILLET_STEPS; i++) rim.push(at(outer, i));
  rim.push([0, c]);
  for (let i = 0; i + 1 < rim.length; i++) t.poly([[0, 0], rim[i]!, rim[i + 1]!], h, paving);
  for (let i = 0; i < FILLET_STEPS; i++) {
    t.poly([at(r, i), at(r, i + 1), at(outer, i + 1), at(outer, i)], h, curb);
    const [a, b] = [at(r, i), at(r, i + 1)];
    t.wall(a, b, 0, h, curb, [c - (a[0] + b[0]) / 2, c - (a[1] + b[1]) / 2]);
  }
  t.wall([0, 0], [c, 0], 0, h, paving, [0, -1]).wall([0, 0], [0, c], 0, h, paving, [-1, 0]);
}

/** Starts of as many `size` marks with `gap` between them as fit in [from, to], centred. */
function evenRow(from: number, to: number, size: number, gap: number): number[] {
  const n = Math.max(0, Math.floor((to - from + gap) / (size + gap)));
  const start = (from + to - n * size - (n - 1) * gap) / 2;
  return Array.from({ length: n }, (_, i) => start + i * (size + gap));
}

/** Pedestrian crossing across the north arm of a junction. */
function zebra(t: TileWriter): void {
  const stripe = 0.04;
  for (const u of evenRow(SW + 0.035, 1 - SW - 0.035, stripe, 0.035)) {
    t.flat(u, 0.03, u + stripe, SW - 0.025, ROAD.paint, ROAD_COLORS.paint);
  }
}

/** Dashes of 0.3 with gaps of 0.2: the pattern repeats every half tile, so neighbours line up. */
const DASHES: readonly (readonly [number, number])[] = [[0.1, 0.4], [0.6, 0.9]];

function centreLine(t: TileWriter, piece: RoadPieceKind): void {
  const half = ROAD.line / 2;
  const { paint } = ROAD_COLORS;
  if (piece === 'straight' || piece === 'end') {
    for (const [v0, v1] of piece === 'end' ? DASHES.slice(0, 1) : DASHES) t.flat(0.5 - half, v0, 0.5 + half, v1, ROAD.paint, paint);
  } else if (piece === 'corner') {
    // Quarter circle of radius 0.5 around the inner (north-east) corner, from the north edge to the east.
    const length = (Math.PI / 2) * 0.5;
    const dash = (length - 2 * 0.1 - 0.16) / 2;
    for (const s0 of [0.1, length - 0.1 - dash]) {
      t.ring(1, 0, 0.5 - half, 0.5 + half, -s0 / 0.5, -(s0 + dash) / 0.5, 3, ROAD.paint, paint);
    }
  }
}

// --- highway ---------------------------------------------------------------------------------

/** Highway piece: canonical lanes run north-south; a tee has a side road from the west, a cross from both sides. */
export function buildHighwayPiece({ piece, rotation }: RoadPiece): MeshData {
  const t = new TileWriter();
  t.turned(rotation, () => {
    const mask = CANONICAL_MASK[piece];
    const west = (mask & W) !== 0;
    const east = (mask & E) !== 0;
    t.flat(0, 0, 1, 1, 0, ROAD_COLORS.highwayAsphalt);
    t.turned(0, () => highwaySide(t, west));
    t.turned(2, () => highwaySide(t, east));
    median(t, west || east);
    if (!west && !east) laneDashes(t);
  });
  return t.b.build();
}

/** Where a side road joins, the shoulder and median stop over the road's roadway width. */
function solidSpans(open: boolean): (readonly [number, number])[] {
  return open ? [[0, SW], [1 - SW, 1]] : [[0, 1]];
}

/** West shoulder and edge line; across a side road's mouth the edge line turns into a give-way dash. */
function highwaySide(t: TileWriter, open: boolean): void {
  const y = ROAD.paint;
  const sh = HIGHWAY.shoulder;
  const { shoulder, paint } = ROAD_COLORS;
  for (const [v0, v1] of solidSpans(open)) t.flat(0, v0, sh, v1, y, shoulder).flat(sh, v0, sh + ROAD.line, v1, y, paint);
  if (!open) return;
  for (const v of evenRow(SW + 0.03, 1 - SW - 0.03, 0.05, 0.04)) t.flat(sh, v, sh + ROAD.line, v + 0.05, y, paint);
}

function median(t: TileWriter, open: boolean): void {
  const m = HIGHWAY.medianHalf;
  const h = HIGHWAY.medianTop;
  const { median: side, medianTop, innerLine } = ROAD_COLORS;
  const [u0, u1] = [0.5 - m, 0.5 + m];
  for (const [v0, v1] of solidSpans(open)) {
    t.flat(u0, v0, u1, v1, h, medianTop);
    t.wall([u0, v0], [u0, v1], 0, h, side, [-1, 0]).wall([u1, v0], [u1, v1], 0, h, side, [1, 0]);
    t.wall([u0, v0], [u1, v0], 0, h, side, [0, -1]).wall([u0, v1], [u1, v1], 0, h, side, [0, 1]);
    t.flat(u0 - ROAD.line, v0, u0, v1, ROAD.paint, innerLine).flat(u1, v0, u1 + ROAD.line, v1, ROAD.paint, innerLine);
  }
}

/** Dashed line between the two lanes of each carriageway (dash 0.25, period 0.5). */
function laneDashes(t: TileWriter): void {
  const half = ROAD.line / 2;
  const centre = (HIGHWAY.shoulder + ROAD.line + 0.5 - HIGHWAY.medianHalf - ROAD.line) / 2;
  for (const u of [centre, 1 - centre]) {
    for (const v0 of [0.125, 0.625]) t.flat(u - half, v0, u + half, v0 + 0.25, ROAD.paint, ROAD_COLORS.paint);
  }
}
